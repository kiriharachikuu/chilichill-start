import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { resetRateLimits } from '../src/lib/rate-limit';
import { invalidateRegistrationSettingsCache } from '../src/services/registration-settings';
import { prisma } from '../src/prisma';
import {
  invalidateMaintenanceSettingsCache,
  MAINTENANCE_SETTING_KEY,
} from '../src/services/maintenance-settings';

// 安全加固回归测试：
// - 公开读接口限流：按端点家族 + IP 计数，60 次/分钟；/api/meta、/api/auth 不受限流影响
// - 登录连续失败锁定：同账号 5 次失败锁 15 分钟，正确密码也拒绝
// - 登录/注册 IP 留痕：registerIp / lastLoginIp / lastLoginAt 落库
// - 设置保存审计：PUT 设置写入 AdminAuditLog

const ADMIN_EMAIL = 'security-admin@test.dev';
const USER_EMAIL = 'security-user@test.dev';
const PASSWORD = 'password-123';

let app: FastifyInstance;
let adminToken: string;

async function loginToken(email: string, password: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = res.cookies.find((entry) => entry.name === 'spaceport_token');
  expect(cookie).toBeDefined();
  return cookie!.value;
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();

  resetRateLimits();
  await prisma.user.deleteMany({ where: { email: { in: [ADMIN_EMAIL, USER_EMAIL] } } });
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  // uid 900041+/900042+ 避开正式号段
  await prisma.user.create({
    data: { email: ADMIN_EMAIL, nickname: '安全测试管理员', passwordHash, uid: 900041, role: 'ADMIN' },
    select: { id: true },
  });
  await prisma.user.create({
    data: { email: USER_EMAIL, nickname: '安全测试成员', passwordHash, uid: 900042 },
    select: { id: true },
  });
  adminToken = await loginToken(ADMIN_EMAIL, PASSWORD);
});

afterAll(async () => {
  await prisma.systemSetting.deleteMany({ where: { key: { in: [MAINTENANCE_SETTING_KEY, 'registration'] } } });
  invalidateMaintenanceSettingsCache();
  invalidateRegistrationSettingsCache();
  await prisma.user.deleteMany({ where: { email: { in: [ADMIN_EMAIL, USER_EMAIL] } } });
  resetRateLimits();
  await app.close();
  await prisma.$disconnect();
});

describe('公开读接口限流', () => {
  it('/api/groups 超过 60 次/分钟返回 429 RATE_LIMITED（详情页共享同一家族桶）', async () => {
    resetRateLimits();

    for (let i = 0; i < 60; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/api/groups?page=1&pageSize=12' });
      expect(res.statusCode, `第 ${i + 1} 次请求`).toBe(200);
    }

    const blocked = await app.inject({ method: 'GET', url: '/api/groups' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(blocked.json().error.retryAfterSeconds).toBeGreaterThan(0);

    // 详情路径同样被拦（共享家族桶，防逐 ID 绕过）
    const detail = await app.inject({ method: 'GET', url: '/api/groups/cmxyz00000000000000000000' });
    expect(detail.statusCode).toBe(429);
  });

  it('/api/meta 与 /api/auth/me 不受公开读限流影响', async () => {
    // 不重置：沿用上一用例打满的 /api/groups 桶
    expect((await app.inject({ method: 'GET', url: '/api/meta' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me' })).statusCode).toBe(200);
  });

  it('其他端点家族（/api/gallery）独立计数', async () => {
    // /api/groups 已满但 /api/gallery 正常
    const res = await app.inject({ method: 'GET', url: '/api/gallery?page=1&pageSize=12' });
    expect(res.statusCode).toBe(200);
  });
});

describe('登录连续失败锁定', () => {
  it('连续失败 5 次后锁定，正确密码也返回 429 LOGIN_LOCKED', async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: USER_EMAIL, password: 'totally-wrong' },
      });
      expect(res.statusCode).toBe(401);
    }

    const locked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: USER_EMAIL, password: PASSWORD },
    });
    expect(locked.statusCode).toBe(429);
    expect(locked.json()).toMatchObject({ error: { code: 'LOGIN_LOCKED' } });
    expect(locked.json().error.retryAfterSeconds).toBeGreaterThan(0);

    // 不存在邮箱不受该账号锁定影响（防枚举语义保持一致仍为 401）
    const other = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'no-such@test.dev', password: PASSWORD },
    });
    expect(other.statusCode).toBe(401);
  });

  it('失败窗口内未达 5 次不锁定，成功后计数清零', async () => {
    // 换一个邮箱验证正常路径：失败 2 次后成功登录
    for (let i = 0; i < 2; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: ADMIN_EMAIL, password: 'wrong-again' },
      });
    }
    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: ADMIN_EMAIL, password: PASSWORD },
    });
    expect(ok.statusCode, ok.body).toBe(200);
  });
});

describe('登录/注册 IP 留痕', () => {
  it('注册时写入 registerIp，登录后刷新 lastLoginIp / lastLoginAt', async () => {
    const email = 'ip-trace@test.dev';
    await prisma.user.deleteMany({ where: { email } });

    // inject 的 IP 恒为 127.0.0.1；注册无需验证码场景直接走通（后台开关默认开启时需 code，
    // 这里直接写库走不到验证码分支，因此用 API 注册前先关闭验证码开关）
    await prisma.systemSetting.upsert({
      where: { key: 'registration' },
      update: { value: JSON.stringify({ emailCodeRequired: false, registrationClosed: false }) },
      create: { key: 'registration', value: JSON.stringify({ emailCodeRequired: false, registrationClosed: false }) },
    });
    // 前面的 meta 请求已把注册设置装入内存缓存，必须失效后重读
    invalidateRegistrationSettingsCache();

    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password: 'password-123', nickname: 'IP留痕测试', agreedPolicy: true },
    });
    expect(reg.statusCode, reg.body).toBe(201);

    const registered = await prisma.user.findUnique({ where: { email }, select: { registerIp: true } });
    expect(registered?.registerIp).toBe('127.0.0.1');

    // 前面用例已消耗同 IP 的登录限流配额，重置后验证留痕逻辑
    resetRateLimits();
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'password-123' },
    });
    expect(login.statusCode, login.body).toBe(200);

    const afterLogin = await prisma.user.findUnique({
      where: { email },
      select: { lastLoginIp: true, lastLoginAt: true },
    });
    expect(afterLogin?.lastLoginIp).toBe('127.0.0.1');
    expect(afterLogin?.lastLoginAt).toBeTruthy();

    await prisma.user.deleteMany({ where: { email } });
    await prisma.systemSetting.deleteMany({ where: { key: 'registration' } });
  });
});

describe('设置保存审计日志', () => {
  it('管理员保存设置写入 AdminAuditLog（操作者/动作/目标/内容）', async () => {
    const before = await prisma.adminAuditLog.count({ where: { action: 'SETTINGS_MAINTENANCE_UPDATE' } });

    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings/maintenance',
      headers: { cookie: `spaceport_token=${adminToken}` },
      payload: { enabled: false },
    });
    expect(put.statusCode, put.body).toBe(200);

    const after = await prisma.adminAuditLog.count({ where: { action: 'SETTINGS_MAINTENANCE_UPDATE' } });
    expect(after).toBe(before + 1);

    const log = await prisma.adminAuditLog.findFirst({
      where: { action: 'SETTINGS_MAINTENANCE_UPDATE' },
      orderBy: { createdAt: 'desc' },
    });
    expect(log?.actorNickname).toBe('安全测试管理员');
    expect(log?.targetType).toBe('SETTING');
    expect(log?.targetId).toBe('maintenance');
    expect(JSON.parse(log?.detail ?? '{}')).toEqual({ enabled: false });
  });
});
