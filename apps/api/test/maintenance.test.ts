import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';
import {
  invalidateMaintenanceSettingsCache,
  MAINTENANCE_SETTING_KEY,
} from '../src/services/maintenance-settings';

// 维护模式：
// - GET/PUT /api/admin/settings/maintenance 仅管理员可用（未登录 401、普通成员 403）
// - 关闭时全站正常访问
// - 开启后：匿名/普通成员访问业务 API 返回 503 MAINTENANCE_MODE；
//   登录/退出与健康检查放行；/api/meta 只返回维护标记；
//   管理员实时读库确认角色后放行，仍可正常访问全站

const ADMIN_EMAIL = 'maintenance-admin@test.dev';
const USER_EMAIL = 'maintenance-user@test.dev';
const PASSWORD = 'password-123';

let app: FastifyInstance;
let adminToken: string;
let userToken: string;

async function loginToken(email: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: PASSWORD },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = res.cookies.find((entry) => entry.name === 'spaceport_token');
  expect(cookie).toBeDefined();
  return cookie!.value;
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();

  await prisma.user.deleteMany({ where: { email: { in: [ADMIN_EMAIL, USER_EMAIL] } } });
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  // uid 900031+/900032+ 避开正式号段
  await prisma.user.create({
    data: { email: ADMIN_EMAIL, nickname: '维护模式管理员', passwordHash, uid: 900031, role: 'ADMIN' },
    select: { id: true },
  });
  await prisma.user.create({
    data: { email: USER_EMAIL, nickname: '维护模式成员', passwordHash, uid: 900032 },
    select: { id: true },
  });
  adminToken = await loginToken(ADMIN_EMAIL);
  userToken = await loginToken(USER_EMAIL);

  await prisma.systemSetting.deleteMany({ where: { key: MAINTENANCE_SETTING_KEY } });
  invalidateMaintenanceSettingsCache();
});

afterAll(async () => {
  // 清理维护开关，避免影响同库其他测试文件
  await prisma.systemSetting.deleteMany({ where: { key: MAINTENANCE_SETTING_KEY } });
  invalidateMaintenanceSettingsCache();
  await prisma.user.deleteMany({ where: { email: { in: [ADMIN_EMAIL, USER_EMAIL] } } });
  await app.close();
  await prisma.$disconnect();
});

function getMaintenance(token: string) {
  return app.inject({
    method: 'GET',
    url: '/api/admin/settings/maintenance',
    headers: { cookie: `spaceport_token=${token}` },
  });
}

function putMaintenance(payload: unknown, token: string) {
  return app.inject({
    method: 'PUT',
    url: '/api/admin/settings/maintenance',
    headers: { cookie: `spaceport_token=${token}` },
    payload,
  });
}

function getPublic(url: string, token?: string) {
  return app.inject({
    method: 'GET',
    url,
    headers: token ? { cookie: `spaceport_token=${token}` } : {},
  });
}

describe('维护模式', () => {
  it('未登录读取设置返回 401，普通成员返回 403', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/settings/maintenance' })).statusCode).toBe(401);
    expect((await getMaintenance(userToken)).statusCode).toBe(403);
    expect((await putMaintenance({ enabled: true }, userToken)).statusCode).toBe(403);
  });

  it('默认关闭，meta 下发 maintenance.enabled=false', async () => {
    const res = await getMaintenance(adminToken);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().item).toEqual({ enabled: false });

    const meta = await getPublic('/api/meta');
    expect(meta.statusCode, meta.body).toBe(200);
    expect(meta.json().maintenance).toEqual({ enabled: false });
  });

  it('关闭时业务接口正常访问', async () => {
    const res = await getPublic('/api/groups');
    expect(res.statusCode, res.body).toBe(200);
  });

  it('开启后匿名访问业务接口返回 503 MAINTENANCE_MODE', async () => {
    const put = await putMaintenance({ enabled: true }, adminToken);
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json().item).toEqual({ enabled: true });

    const res = await getPublic('/api/groups');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: { code: 'MAINTENANCE_MODE' } });
  });

  it('开启后普通成员访问业务接口同样被拦截', async () => {
    const res = await getPublic('/api/groups', userToken);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: { code: 'MAINTENANCE_MODE' } });
  });

  it('开启后健康检查与登录接口放行', async () => {
    expect((await getPublic('/api/health')).statusCode).toBe(200);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: USER_EMAIL, password: PASSWORD },
    });
    expect(login.statusCode, login.body).toBe(200);
  });

  it('开启后 meta 只返回维护标记，不下发业务数据', async () => {
    const res = await getPublic('/api/meta');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.maintenance).toEqual({ enabled: true });
    expect(body.regions).toBeUndefined();
    expect(body.about).toBeUndefined();
  });

  it('开启后管理员仍可正常访问业务接口与完整 meta', async () => {
    const groups = await getPublic('/api/groups', adminToken);
    expect(groups.statusCode, groups.body).toBe(200);

    const meta = await getPublic('/api/meta', adminToken);
    expect(meta.statusCode, meta.body).toBe(200);
    expect(meta.json().maintenance).toEqual({ enabled: true });
    expect(meta.json().about).toBeDefined();
  });

  it('关闭后恢复放行', async () => {
    const put = await putMaintenance({ enabled: false }, adminToken);
    expect(put.statusCode, put.body).toBe(200);

    const res = await getPublic('/api/groups');
    expect(res.statusCode, res.body).toBe(200);
  });
});
