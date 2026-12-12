import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import type { AdminBadgeView } from '@spaceport/shared';
import { buildApp } from '../src/app';
import { resetRateLimits } from '../src/lib/rate-limit';
import { prisma } from '../src/prisma';

// 勋章后台管理集成测试：权限、CRUD、key 冲突、手动发放幂等、撤销、审计留痕。
// 测试库无种子数据，勋章全部由用例自建自清。

const PASSWORD = 'Passw0rd!test';
const ADMIN_EMAIL = 'badge-admin@test.dev';
const TARGET_EMAIL = 'badge-target@test.dev';
const TARGET_UID = 900220;
const TEST_KEY = 'adm-test';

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

describe('勋章后台管理', () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let targetCookie: string;
  let targetUserId: string;
  let adminUserId: string;
  let badgeId: string;

  const asAdmin = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie: `spaceport_token=${adminCookie}` } });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    resetRateLimits();

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const admin = await prisma.user.create({
      data: { email: ADMIN_EMAIL, nickname: '勋章管理员', passwordHash, role: 'ADMIN', uid: 900221 },
    });
    adminUserId = admin.id;
    const target = await prisma.user.create({
      data: { email: TARGET_EMAIL, nickname: '目标用户', passwordHash, uid: TARGET_UID },
    });
    targetUserId = target.id;

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: ADMIN_EMAIL, password: PASSWORD },
    });
    expect(adminLogin.statusCode, adminLogin.body).toBe(200);
    adminCookie = adminLogin.cookies.find((entry) => entry.name === 'spaceport_token')?.value ?? '';

    const targetLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: TARGET_EMAIL, password: PASSWORD },
    });
    expect(targetLogin.statusCode, targetLogin.body).toBe(200);
    targetCookie = targetLogin.cookies.find((entry) => entry.name === 'spaceport_token')?.value ?? '';
  });

  afterAll(async () => {
    await prisma.badge.deleteMany({ where: { key: TEST_KEY } });
    // AdminAuditLog.actorId 外键指向用户且无级联，先清审计再删用户
    await prisma.adminAuditLog.deleteMany({ where: { actorId: adminUserId } });
    await prisma.user.deleteMany({ where: { email: { in: [ADMIN_EMAIL, TARGET_EMAIL] } } });
    await prisma.$disconnect();
    await app.close();
  });

  it('未登录 401，普通用户 403', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/api/admin/badges' });
    expect(anonymous.statusCode).toBe(401);
    const normal = await app.inject({
      method: 'GET',
      url: '/api/admin/badges',
      headers: { cookie: `spaceport_token=${targetCookie}` },
    });
    expect(normal.statusCode).toBe(403);
  });

  it('创建勋章成功并写审计；key 冲突 400；非法 key 400', async () => {
    const created = await asAdmin('POST', '/api/admin/badges', {
      key: TEST_KEY,
      name: '管理测试勋章',
      description: '后台管理测试用',
      icon: '🧪',
      conditionType: 'EXTERNAL',
      enabled: true,
      sortOrder: 5,
    });
    expect(created.statusCode, created.body).toBe(201);
    const item = created.json<{ item: AdminBadgeView }>().item;
    badgeId = item.id;
    expect(item.key).toBe(TEST_KEY);
    expect(item.grantCount).toBe(0);

    const audit = await prisma.adminAuditLog.count({
      where: { action: 'badge.create', targetId: badgeId },
    });
    expect(audit).toBe(1);

    const conflict = await asAdmin('POST', '/api/admin/badges', { key: TEST_KEY, name: '重复标识' });
    expect(conflict.statusCode).toBe(400);
    expect(conflict.json<{ error: { code: string } }>().error.code).toBe('BADGE_KEY_EXISTS');

    const invalid = await asAdmin('POST', '/api/admin/badges', { key: '非法 Key!', name: 'x' });
    expect(invalid.statusCode).toBe(400);
  });

  it('列表含禁用勋章与发放数；PATCH 更新不改 key', async () => {
    await asAdmin('POST', '/api/admin/badges', { key: 'adm-test-off', name: '停用勋章', enabled: false });

    const list = await asAdmin('GET', '/api/admin/badges');
    expect(list.statusCode, list.body).toBe(200);
    const items = list.json<{ items: AdminBadgeView[] }>().items;
    expect(items.some((entry) => entry.key === 'adm-test-off' && !entry.enabled)).toBe(true);

    const patched = await asAdmin('PATCH', `/api/admin/badges/${badgeId}`, { name: '改名勋章', enabled: false });
    expect(patched.statusCode, patched.body).toBe(200);
    const item = patched.json<{ item: AdminBadgeView }>().item;
    expect(item.name).toBe('改名勋章');
    expect(item.enabled).toBe(false);
    expect(item.key).toBe(TEST_KEY);

    // 恢复启用，供后续发放用例使用
    await asAdmin('PATCH', `/api/admin/badges/${badgeId}`, { enabled: true });
    await prisma.badge.deleteMany({ where: { key: 'adm-test-off' } });
  });

  it('手动发放幂等：首次 granted，重复 duplicate；用户不存在 404', async () => {
    const first = await asAdmin('POST', `/api/admin/badges/${badgeId}/grant`, { uid: TARGET_UID });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ granted: true, duplicate: false });

    const again = await asAdmin('POST', `/api/admin/badges/${badgeId}/grant`, { uid: TARGET_UID });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ granted: false, duplicate: true });

    expect(await prisma.userBadge.count({ where: { badgeId, userId: targetUserId } })).toBe(1);

    const missing = await asAdmin('POST', `/api/admin/badges/${badgeId}/grant`, { uid: 999999 });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('USER_NOT_FOUND');
  });

  it('获得记录分页返回；撤销后记录清空且保留发放日志', async () => {
    const grants = await asAdmin('GET', `/api/admin/badges/${badgeId}/grants?page=1&pageSize=10`);
    expect(grants.statusCode, grants.body).toBe(200);
    const body = grants.json<{ items: { uid: number }[]; total: number }>();
    expect(body.total).toBe(1);
    expect(body.items[0].uid).toBe(TARGET_UID);

    const revoked = await asAdmin('DELETE', `/api/admin/badges/${badgeId}/grants/${targetUserId}`);
    expect(revoked.statusCode, revoked.body).toBe(204);
    expect(await prisma.userBadge.count({ where: { badgeId } })).toBe(0);
    // 历史发放日志保留
    expect(await prisma.badgeGrantLog.count({ where: { badgeId } })).toBeGreaterThanOrEqual(1);

    const audit = await prisma.adminAuditLog.count({ where: { action: 'badge.revoke', targetId: badgeId } });
    expect(audit).toBe(1);
  });

  it('删除勋章级联清理并写审计', async () => {
    // 先发放一条，验证级联删除
    await asAdmin('POST', `/api/admin/badges/${badgeId}/grant`, { uid: TARGET_UID });

    const deleted = await asAdmin('DELETE', `/api/admin/badges/${badgeId}`);
    expect(deleted.statusCode, deleted.body).toBe(204);
    expect(await prisma.badge.count({ where: { id: badgeId } })).toBe(0);
    expect(await prisma.userBadge.count({ where: { badgeId } })).toBe(0);
    expect(await prisma.badgeGrantLog.count({ where: { badgeId } })).toBe(0);

    const audit = await prisma.adminAuditLog.count({ where: { action: 'badge.delete', targetId: badgeId } });
    expect(audit).toBe(1);

    const missing = await asAdmin('PATCH', `/api/admin/badges/${badgeId}`, { name: '不存在' });
    expect(missing.statusCode).toBe(404);
  });

  it('手动发放成功产生站内通知；重复发放不重复通知', async () => {
    // 独立勋章自建自清，避免影响前面删除/审计用例
    const badge = await prisma.badge.create({
      data: { key: 'adm-notify', name: '通知测试勋章', conditionType: 'EXTERNAL', enabled: true },
    });
    const where = {
      userId: targetUserId,
      type: 'BADGE_GRANTED',
      content: '恭喜获得勋章「通知测试勋章」',
    } as const;
    try {
      const first = await asAdmin('POST', `/api/admin/badges/${badge.id}/grant`, { uid: TARGET_UID });
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toMatchObject({ granted: true, duplicate: false });

      await waitFor(async () => (await prisma.notification.count({ where })) === 1);
      const notification = await prisma.notification.findFirst({ where });
      expect(notification).toMatchObject({ linkUrl: `/space/${TARGET_UID}?tab=badges`, readAt: null });

      const again = await asAdmin('POST', `/api/admin/badges/${badge.id}/grant`, { uid: TARGET_UID });
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json()).toMatchObject({ granted: false, duplicate: true });
      await sleep(100);
      expect(await prisma.notification.count({ where })).toBe(1);
    } finally {
      // 勋章级联清理 UserBadge/GrantLog；通知随用户删除级联
      await prisma.badge.delete({ where: { id: badge.id } });
    }
  });
});