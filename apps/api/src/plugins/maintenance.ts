import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../lib/errors';
import { freshRole } from './auth';
import { getStoredMaintenanceSettings } from '../services/maintenance-settings';

// 维护模式下仍然放行的接口：
// - /api/health：存活探针
// - /api/auth/login、/api/auth/logout：保证管理员可登入/登出
// - /api/meta：路由内自行短路，只返回维护标记不返回业务数据
const MAINTENANCE_WHITELIST = new Set([
  '/api/health',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/meta',
]);

/**
 * 维护模式全局闸门：开启后除管理员外所有 /api 请求返回 503 MAINTENANCE_MODE。
 * 管理员判定实时读库（而非 JWT 角色快照），避免降权账号凭旧 token 绕过维护模式。
 */
export function registerMaintenanceGate(app: FastifyInstance) {
  app.addHook('onRequest', async (request: FastifyRequest) => {
    // CORS 预检请求不拦截
    if (request.method === 'OPTIONS') {
      return;
    }
    if (!request.url.startsWith('/api')) {
      return;
    }

    const maintenance = await getStoredMaintenanceSettings();
    if (!maintenance.enabled) {
      return;
    }

    const path = request.url.split('?')[0];
    if (MAINTENANCE_WHITELIST.has(path)) {
      return;
    }

    const token = request.cookies?.spaceport_token;
    if (token) {
      try {
        const payload = app.jwt.verify<{ sub?: string }>(token);
        if (payload?.sub) {
          const role = await freshRole(payload.sub);
          if (role === 'ADMIN') {
            return;
          }
        }
      } catch {
        // token 无效/过期：按未登录访客处理，走维护拦截
      }
    }

    throw new HttpError(503, 'MAINTENANCE_MODE', '站点维护中，请稍后再访问');
  });
}
