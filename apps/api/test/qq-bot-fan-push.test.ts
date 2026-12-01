import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';

// WebSocket 假实现：记录连接与发送帧，供 ws-client 用例手动派发 op10/op0
const { FakeWebSocket } = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  class FakeWebSocket {
    static OPEN = 1;
    static instances: FakeWebSocket[] = [];
    url: string;
    readyState = 1;
    sent: string[] = [];
    private listeners = new Map<string, Listener[]>();
    constructor(url: string) {
      this.url = url;
      FakeWebSocket.instances.push(this);
    }
    on(event: string, listener: Listener): this {
      const list = this.listeners.get(event) ?? [];
      list.push(listener);
      this.listeners.set(event, list);
      return this;
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }
    send(data: string): void {
      this.sent.push(data);
    }
    close(): void {
      this.readyState = 3;
      this.emit('close');
    }
    removeAllListeners(): this {
      this.listeners.clear();
      return this;
    }
  }
  return { FakeWebSocket };
});
vi.mock('ws', () => ({ default: FakeWebSocket }));

import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';
import { resetQQBotStateForTests } from '../src/services/qq-bot/client';
import { broadcastQQBotFanMessage, resolveGroupQrcodeImage } from '../src/services/qq-bot/fan-push';
import {
  buildNewGroupMessage,
  buildNewGroupsBatchMessage,
  buildNewSiteMessage,
  buildNewSitesBatchMessage,
} from '../src/services/qq-bot/notify';
import { saveStoredQQBotSettings, type StoredQQBotSettings } from '../src/services/qq-bot/settings';
import { startQQBotWS, stopQQBotWS } from '../src/services/qq-bot/ws-client';

// 粉丝群上新推送：
// - 单条/批量上新文案与二维码图片解析
// - broadcastQQBotFanMessage：仅勾选群、富媒体降级、全部失败汇总
// - 审核通过触发推送（单条 CREATE / UPDATE 不推 / 批量聚合）
// - WebSocket 通道：op10 → Identify → 群事件入库

const ADMIN_EMAIL = 'qqbot-fanpush-admin@test.dev';
const USER_EMAIL = 'qqbot-fanpush-user@test.dev';
const ALL_EMAILS = [ADMIN_EMAIL, USER_EMAIL];
const TAG_ID = 't-fanpush';
const SITE_BASE = 'https://space.example.com';
const uploadsDir = fileURLToPath(new URL('../public/uploads', import.meta.url));

let app: FastifyInstance;
let adminId: string;
let userId: string;
let adminToken: string;
const tempFiles: string[] = [];

function jsonRes(data: unknown, opts: { ok?: boolean; status?: number; statusText?: string } = {}) {
  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    statusText: opts.statusText ?? 'OK',
    json: async () => data,
  } as Response;
}

function mockLogger(): FastifyBaseLogger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as FastifyBaseLogger;
}

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error('waitFor 超时：后台推送未执行');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function saveSettings(overrides: Partial<StoredQQBotSettings> = {}): Promise<void> {
  await saveStoredQQBotSettings({
    appId: '102000001',
    appSecret: 'secret-abc',
    groupOpenId: null,
    channelId: null,
    enabled: true,
    notify: { submission: true, report: true, dailyReport: true, newGroup: true, newSite: true },
    dailyReportTime: '10:00',
    siteBaseUrl: SITE_BASE,
    ...overrides,
  });
}

/** 构造一个真实存在于 uploads 目录的临时二维码文件 */
async function createUploadFile(): Promise<{ name: string; filePath: string }> {
  await mkdir(uploadsDir, { recursive: true });
  const name = `fanpush-test-${randomUUID()}.png`;
  const filePath = join(uploadsDir, name);
  await writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  tempFiles.push(filePath);
  return { name, filePath };
}

/** 清理本文件种子内容（投稿/群/站点/审计），保留用户与标签 */
async function cleanupContent(): Promise<void> {
  const users = await prisma.user.findMany({ where: { email: { in: ALL_EMAILS } }, select: { id: true } });
  const ids = users.map((user) => user.id);
  await prisma.submission.deleteMany({ where: { OR: [{ submitterId: { in: ids } }, { reviewerId: { in: ids } }] } });
  await prisma.adminAuditLog.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.group.deleteMany({ where: { uploaderId: { in: ids } } });
  await prisma.site.deleteMany({ where: { uploaderId: { in: ids } } });
}

async function cleanupAll(): Promise<void> {
  await cleanupContent();
  await prisma.tag.deleteMany({ where: { id: TAG_ID } });
  await prisma.user.deleteMany({ where: { email: { in: ALL_EMAILS } } });
  await prisma.botBoundGroup.deleteMany({});
  await prisma.systemSetting.deleteMany({ where: { key: 'qq-bot' } });
}

beforeAll(async () => {
  await cleanupAll();
  app = await buildApp();
  await app.ready();
  const admin = await prisma.user.create({
    data: { email: ADMIN_EMAIL, nickname: '上新推送管理员', passwordHash: 'test-only', uid: 900051, role: 'ADMIN' },
    select: { id: true },
  });
  const user = await prisma.user.create({
    data: { email: USER_EMAIL, nickname: '上新投稿成员', passwordHash: 'test-only', uid: 900052 },
    select: { id: true },
  });
  adminId = admin.id;
  userId = user.id;
  adminToken = app.jwt.sign({ sub: adminId, role: 'ADMIN', nickname: '上新推送管理员' });
  await prisma.tag.create({ data: { id: TAG_ID, name: '上新测试', slug: 'fanpush-test', scope: 'BOTH' } });
});

afterAll(async () => {
  stopQQBotWS();
  await cleanupAll();
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  stopQQBotWS();
  await cleanupContent();
  await prisma.systemSetting.deleteMany({ where: { key: 'qq-bot' } });
  await prisma.botBoundGroup.deleteMany({});
  resetQQBotStateForTests();
  FakeWebSocket.instances.length = 0;
});

afterEach(async () => {
  stopQQBotWS();
  vi.unstubAllGlobals();
  await Promise.all(tempFiles.splice(0).map((file) => rm(file, { force: true })));
});

/** token 请求 + 富媒体上传 + 消息发送的通用 fetch mock（按 URL 分发） */
function mockOpenApiFetch(opts: { uploadOk?: boolean; sendOk?: boolean } = {}) {
  return vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.endsWith('/app/getAppAccessToken')) {
      return jsonRes({ access_token: 'tok-1', expires_in: '7200' });
    }
    if (url.endsWith('/files')) {
      return opts.uploadOk === false
        ? jsonRes({ code: 40001, message: 'media fail' }, { ok: false, status: 400 })
        : jsonRes({ file_info: 'FILE-INFO-1' });
    }
    return opts.sendOk === false
      ? jsonRes({ code: 22009, message: 'send fail' }, { ok: false, status: 400 })
      : jsonRes({ id: 'msg-1' });
  });
}

function messageCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter((call) => String(call[0]).includes('/messages'));
}

describe('上新推送文案', () => {
  const groupInfo = {
    id: 'g-1',
    name: '辣椒粉丝群',
    platform: 'QQ',
    type: 'GENERAL',
    description: '一起聊辣椒的粉丝群',
    groupNumber: '123456789',
    joinUrl: 'https://qm.qq.com/abc',
    qrcodeUrl: null,
  };

  it('buildNewGroupMessage 含群号/加群链接/空间站详情/二维码提示', () => {
    const message = buildNewGroupMessage(groupInfo, SITE_BASE, true);
    expect(message).toContain('新粉丝群上架：辣椒粉丝群');
    expect(message).toContain('平台：QQ｜类型：GENERAL');
    expect(message).toContain('简介：一起聊辣椒的粉丝群');
    expect(message).toContain('群号：123456789');
    expect(message).toContain('加群链接：https://qm.qq.com/abc');
    expect(message).toContain(`空间站详情：${SITE_BASE}/groups/g-1`);
    expect(message).toContain('扫码见图片');
  });

  it('buildNewGroupMessage 空字段省略对应行，无图不带扫码提示', () => {
    const message = buildNewGroupMessage(
      {
        id: 'g-2',
        name: '微博粉丝群',
        platform: 'WEIBO',
        type: 'GENERAL',
        description: null,
        groupNumber: null,
        joinUrl: null,
        qrcodeUrl: null,
      },
      '',
      false,
    );
    expect(message).toContain('新粉丝群上架：微博粉丝群');
    expect(message).not.toContain('简介：');
    expect(message).not.toContain('群号：');
    expect(message).not.toContain('加群链接：');
    expect(message).not.toContain('空间站详情：');
    expect(message).not.toContain('扫码见图片');
  });

  it('buildNewSiteMessage 含站点链接与空间站页面', () => {
    const message = buildNewSiteMessage(
      { id: 's-1', title: '辣椒小站', description: '一个有趣的站点', url: 'https://chili.example.com' },
      SITE_BASE,
    );
    expect(message).toContain('新站点收录：辣椒小站');
    expect(message).toContain('简介：一个有趣的站点');
    expect(message).toContain('站点链接：https://chili.example.com');
    expect(message).toContain(`空间站页面：${SITE_BASE}/sites`);

    const noBase = buildNewSiteMessage(
      { id: 's-1', title: '辣椒小站', description: null, url: 'https://chili.example.com' },
      '',
    );
    expect(noBase).not.toContain('空间站页面：');
    expect(noBase).not.toContain('简介：');
  });

  it('批量文案超过 10 条截断并加「等」', () => {
    const groups = Array.from({ length: 12 }, (_, index) => ({
      ...groupInfo,
      id: `g-${index + 1}`,
      name: `粉丝群${String(index + 1).padStart(2, '0')}`,
      groupNumber: `1000000${String(index + 1).padStart(2, '0')}`,
    }));
    const groupMessage = buildNewGroupsBatchMessage(groups, SITE_BASE);
    expect(groupMessage).toContain('本次上新 12 个粉丝群：');
    expect(groupMessage).toContain('· 粉丝群01（群号 100000001）');
    expect(groupMessage).toContain('· 粉丝群10（群号 100000010）');
    expect(groupMessage).toContain('等');
    expect(groupMessage).not.toContain('粉丝群11');
    expect(groupMessage).toContain(`空间站页面：${SITE_BASE}/groups`);
    expect(buildNewGroupsBatchMessage([], '')).toBe('本次上新 0 个粉丝群：');

    const sites = Array.from({ length: 11 }, (_, index) => ({
      id: `s-${index + 1}`,
      title: `站点${String(index + 1).padStart(2, '0')}`,
      description: null,
      url: `https://site-${index + 1}.example.com`,
    }));
    const siteMessage = buildNewSitesBatchMessage(sites, SITE_BASE);
    expect(siteMessage).toContain('本次上新 11 个站点：');
    expect(siteMessage).toContain('· 站点10');
    expect(siteMessage).toContain('等');
    expect(siteMessage).not.toContain('站点11');
    expect(buildNewSitesBatchMessage([], '')).toBe('本次上新 0 个站点：');
  });
});

describe('resolveGroupQrcodeImage', () => {
  it('/uploads/ 本地文件存在时返回 local 与文件路径', async () => {
    const { name, filePath } = await createUploadFile();
    await expect(resolveGroupQrcodeImage(`/uploads/${name}`, '')).resolves.toEqual({ kind: 'local', filePath });
  });

  it('越界路径与不存在的文件返回 null', async () => {
    await createUploadFile();
    await expect(resolveGroupQrcodeImage('/uploads/../../package.json', SITE_BASE)).resolves.toBeNull();
    await expect(resolveGroupQrcodeImage('/uploads/fanpush-missing-file.png', SITE_BASE)).resolves.toBeNull();
  });

  it('http(s) 绝对地址直接作为 url', async () => {
    await expect(resolveGroupQrcodeImage('https://img.example.com/qr.png', '')).resolves.toEqual({
      kind: 'url',
      url: 'https://img.example.com/qr.png',
    });
    await expect(resolveGroupQrcodeImage('http://img.example.com/qr.png', '')).resolves.toEqual({
      kind: 'url',
      url: 'http://img.example.com/qr.png',
    });
  });

  it('相对路径按 siteBaseUrl 拼接，无 base 返回 null', async () => {
    await expect(resolveGroupQrcodeImage('images/qr.png', `${SITE_BASE}/`)).resolves.toEqual({
      kind: 'url',
      url: `${SITE_BASE}/images/qr.png`,
    });
    await expect(resolveGroupQrcodeImage('/other/qr.png', SITE_BASE)).resolves.toEqual({
      kind: 'url',
      url: `${SITE_BASE}/other/qr.png`,
    });
    await expect(resolveGroupQrcodeImage('images/qr.png', '')).resolves.toBeNull();
  });

  it('空值返回 null', async () => {
    await expect(resolveGroupQrcodeImage(null, SITE_BASE)).resolves.toBeNull();
    await expect(resolveGroupQrcodeImage(undefined, SITE_BASE)).resolves.toBeNull();
    await expect(resolveGroupQrcodeImage('   ', SITE_BASE)).resolves.toBeNull();
  });
});

describe('broadcastQQBotFanMessage', () => {
  it('未配置凭证或未勾选粉丝群时返回失败原因且不发请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const unconfigured = await broadcastQQBotFanMessage('内容');
    expect(unconfigured.ok).toBe(false);
    expect(unconfigured.error).toContain('AppID');

    await saveSettings();
    const noGroup = await broadcastQQBotFanMessage('内容');
    expect(noGroup.ok).toBe(false);
    expect(noGroup.error).toContain('勾选');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('仅向 fanPushEnabled=true 的群发送文本', async () => {
    await saveSettings();
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-A', name: '粉丝甲', fanPushEnabled: true } });
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-B', fanPushEnabled: true } });
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-OFF', fanPushEnabled: false } });
    const fetchMock = mockOpenApiFetch();
    vi.stubGlobal('fetch', fetchMock);

    const result = await broadcastQQBotFanMessage('上新内容');
    expect(result.ok).toBe(true);
    expect(result.sent).toEqual(['群 粉丝甲', '群 G-FAN-B']);
    const sends = messageCalls(fetchMock);
    expect(sends).toHaveLength(2);
    expect(sends.map((call) => String(call[0]))).toEqual([
      'https://api.bot.qq.com/v2/groups/G-FAN-A/messages',
      'https://api.bot.qq.com/v2/groups/G-FAN-B/messages',
    ]);
    expect(JSON.parse(String(sends[0]![1]!.body))).toMatchObject({ content: '上新内容', msg_type: 0 });
  });

  it('富媒体上传成功后发送 msg_type=7 图文消息（url 与本地文件两种来源）', async () => {
    await saveSettings();
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-RICH', fanPushEnabled: true } });
    const fetchMock = mockOpenApiFetch();
    vi.stubGlobal('fetch', fetchMock);

    const byUrl = await broadcastQQBotFanMessage('图文内容', { kind: 'url', url: 'https://img.example.com/qr.png' });
    expect(byUrl.ok).toBe(true);
    const filesCall = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/files'));
    expect(filesCall).toBeDefined();
    expect(String(filesCall![0])).toBe('https://api.bot.qq.com/v2/groups/G-FAN-RICH/files');
    expect(JSON.parse(String(filesCall![1]!.body))).toEqual({
      file_type: 1,
      srv_send_msg: false,
      url: 'https://img.example.com/qr.png',
    });
    const richBody = JSON.parse(String(messageCalls(fetchMock)[0]![1]!.body));
    expect(richBody).toMatchObject({ content: '图文内容', msg_type: 7, media: { file_info: 'FILE-INFO-1' } });

    // 本地文件：file_data 走 base64
    fetchMock.mockClear();
    const { filePath } = await createUploadFile();
    const byLocal = await broadcastQQBotFanMessage('本地图内容', { kind: 'local', filePath });
    expect(byLocal.ok).toBe(true);
    const localFilesCall = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/files'));
    const localFilesBody = JSON.parse(String(localFilesCall![1]!.body));
    expect(localFilesBody.file_type).toBe(1);
    expect(localFilesBody.srv_send_msg).toBe(false);
    expect(typeof localFilesBody.file_data).toBe('string');
    expect(Buffer.from(localFilesBody.file_data, 'base64')).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('富媒体上传失败时降级纯文本仍送达', async () => {
    await saveSettings();
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-FALLBACK', fanPushEnabled: true } });
    const fetchMock = mockOpenApiFetch({ uploadOk: false });
    vi.stubGlobal('fetch', fetchMock);

    const result = await broadcastQQBotFanMessage('降级内容', { kind: 'url', url: 'https://img.example.com/qr.png' });
    expect(result.ok).toBe(true);
    expect(result.sent).toEqual(['群 G-FAN-FALLBACK']);
    const sends = messageCalls(fetchMock);
    expect(sends).toHaveLength(1);
    expect(JSON.parse(String(sends[0]![1]!.body))).toMatchObject({ content: '降级内容', msg_type: 0 });
  });

  it('全部群发送失败时 ok=false 并汇总错误', async () => {
    await saveSettings();
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-FAIL-1', fanPushEnabled: true } });
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-FAIL-2', fanPushEnabled: true } });
    const fetchMock = mockOpenApiFetch({ sendOk: false });
    vi.stubGlobal('fetch', fetchMock);

    const result = await broadcastQQBotFanMessage('失败内容');
    expect(result.ok).toBe(false);
    expect(result.sent).toEqual([]);
    expect(result.error).toContain('22009');
    expect(messageCalls(fetchMock)).toHaveLength(2);
  });
});

describe('审核通过触发上新推送', () => {
  function approve(id: string) {
    return app.inject({
      method: 'POST',
      url: `/api/admin/submissions/${id}/approve`,
      headers: { cookie: `spaceport_token=${adminToken}` },
      payload: {},
    });
  }

  function groupPayload(overrides: Record<string, unknown> = {}) {
    return {
      name: '上新测试群',
      platform: 'QQ',
      groupNumber: '955500001',
      type: 'GENERAL',
      description: '用于上新推送测试的群简介',
      tags: [TAG_ID],
      joinUrl: 'https://qm.qq.com/fanpush',
      ...overrides,
    };
  }

  async function createSubmission(data: {
    entityType: 'GROUP' | 'SITE';
    mode: 'CREATE' | 'UPDATE';
    targetId?: string;
    payload: Record<string, unknown>;
  }): Promise<string> {
    const submission = await prisma.submission.create({
      data: {
        entityType: data.entityType,
        mode: data.mode,
        targetId: data.targetId ?? null,
        payload: JSON.stringify(data.payload),
        submitterId: userId,
      },
      select: { id: true },
    });
    return submission.id;
  }

  it('单条 CREATE GROUP 审核通过后向勾选粉丝群推送图文（含二维码）', async () => {
    await saveSettings();
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-REVIEW', name: '审核推送群', fanPushEnabled: true } });
    const id = await createSubmission({
      entityType: 'GROUP',
      mode: 'CREATE',
      payload: groupPayload({ qrcodeUrl: 'https://img.example.com/qr.png' }),
    });
    const fetchMock = mockOpenApiFetch();
    vi.stubGlobal('fetch', fetchMock);

    const res = await approve(id);
    expect(res.statusCode, res.body).toBe(200);
    const targetId = res.json().targetId as string;
    expect(targetId).toBeTruthy();

    await waitFor(() => messageCalls(fetchMock).length >= 1);
    const filesCall = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/files'));
    expect(filesCall, '二维码应走富媒体上传').toBeDefined();
    const send = messageCalls(fetchMock)[0]!;
    expect(String(send[0])).toBe('https://api.bot.qq.com/v2/groups/G-FAN-REVIEW/messages');
    const body = JSON.parse(String(send[1]!.body));
    expect(body.msg_type).toBe(7);
    expect(body.content).toContain('新粉丝群上架：上新测试群');
    expect(body.content).toContain('群号：955500001');
    expect(body.content).toContain('扫码见图片');
    expect(body.content).toContain(`空间站详情：${SITE_BASE}/groups/${targetId}`);
  });

  it('UPDATE 审核通过不触发上新推送', async () => {
    const group = await prisma.group.create({
      data: {
        name: '已收录群',
        groupNumber: '955500002',
        type: 'GENERAL',
        description: '已收录群的简介内容',
        uploaderId: userId,
      },
      select: { id: true },
    });
    await saveSettings();
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-UPDATE', fanPushEnabled: true } });
    const id = await createSubmission({
      entityType: 'GROUP',
      mode: 'UPDATE',
      targetId: group.id,
      payload: groupPayload({ name: '已收录群改名', groupNumber: '955500002', joinUrl: null }),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await approve(id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().targetId).toBe(group.id);
    expect((await prisma.group.findUnique({ where: { id: group.id } }))!.name).toBe('已收录群改名');

    // 给后台任务留出执行窗口，确认没有推送请求
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('批量审核通过聚合为一条群消息 + 一条站点消息', async () => {
    await saveSettings();
    await prisma.botBoundGroup.create({ data: { groupOpenId: 'G-FAN-BATCH', fanPushEnabled: true } });
    const groupA = await createSubmission({
      entityType: 'GROUP',
      mode: 'CREATE',
      payload: groupPayload({ name: '批量群甲', groupNumber: '955500003' }),
    });
    const groupB = await createSubmission({
      entityType: 'GROUP',
      mode: 'CREATE',
      payload: groupPayload({ name: '批量群乙', groupNumber: '955500004' }),
    });
    const site = await createSubmission({
      entityType: 'SITE',
      mode: 'CREATE',
      payload: {
        title: '批量站点',
        url: 'https://batch-fanpush.example.com',
        description: '批量审核的站点简介',
        tags: [TAG_ID],
      },
    });
    const fetchMock = mockOpenApiFetch();
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/submissions/batch',
      headers: { cookie: `spaceport_token=${adminToken}` },
      payload: { ids: [groupA, groupB, site], action: 'approve' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().succeeded).toHaveLength(3);
    expect(res.json().failed).toEqual([]);

    await waitFor(() => messageCalls(fetchMock).length >= 2);
    const sends = messageCalls(fetchMock);
    expect(sends, '2 群 + 1 站点应聚合为两条消息').toHaveLength(2);
    const contents = sends.map((call) => (JSON.parse(String(call[1]!.body)) as { content: string }).content);
    const groupMessage = contents.find((content) => content.includes('个粉丝群：'));
    const siteMessage = contents.find((content) => content.includes('个站点：'));
    expect(groupMessage).toContain('本次上新 2 个粉丝群：');
    expect(groupMessage).toContain('· 批量群甲（群号 955500003）');
    expect(groupMessage).toContain('· 批量群乙（群号 955500004）');
    expect(siteMessage).toContain('本次上新 1 个站点：');
    expect(siteMessage).toContain('· 批量站点');
    expect(siteMessage).toContain(`空间站页面：${SITE_BASE}/sites`);
    for (const send of sends) {
      expect(String(send[0])).toBe('https://api.bot.qq.com/v2/groups/G-FAN-BATCH/messages');
    }
  });
});

describe('QQ 机器人 WebSocket 事件通道', () => {
  it('未启用时不建立连接也不发请求', async () => {
    await saveSettings({ enabled: false });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    startQQBotWS(mockLogger());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('op10 Hello 后发送 Identify，GROUP_ADD_ROBOT 事件入库', async () => {
    await saveSettings();
    const fetchMock = vi.fn(async (input: unknown) =>
      String(input).endsWith('/app/getAppAccessToken')
        ? jsonRes({ access_token: 'tok-ws', expires_in: '7200' })
        : jsonRes({ url: 'wss://gateway.test/ws' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    startQQBotWS(mockLogger());
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe('wss://gateway.test/ws');

    ws.emit('message', Buffer.from(JSON.stringify({ op: 10, d: { heartbeat_interval: 60000 } })));
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      op: 2,
      d: { token: 'QQBot tok-ws', intents: 1 << 25, shard: [0, 1] },
    });

    ws.emit(
      'message',
      Buffer.from(JSON.stringify({ op: 0, s: 1, t: 'GROUP_ADD_ROBOT', d: { group_openid: 'G-WS-1' } })),
    );
    await waitFor(async () => (await prisma.botBoundGroup.count({ where: { groupOpenId: 'G-WS-1' } })) === 1);
    const row = await prisma.botBoundGroup.findUnique({ where: { groupOpenId: 'G-WS-1' } });
    expect(row).toMatchObject({ source: 'GROUP_ADD_ROBOT', fanPushEnabled: false });
  });
});
