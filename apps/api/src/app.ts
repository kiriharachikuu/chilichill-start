import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { env } from './env';
import { registerErrorHandler } from './lib/errors';
import { enforcePublicReadRateLimit } from './lib/rate-limit';
import { registerAuthPlugin } from './plugins/auth';
import { registerVisitorAudit } from './plugins/visitor-audit';
import { registerMaintenanceGate } from './plugins/maintenance';
import { adminContentRoutes } from './routes/admin/content';
import { adminDashboardRoutes } from './routes/admin/dashboard';
import { adminReviewRoutes } from './routes/admin/review';
import { adminRulesRoutes } from './routes/admin/rules';
import { adminTagsRoutes } from './routes/admin/tags';
import { adminUsersRoutes } from './routes/admin/users';
import { registerTurnstile } from './lib/turnstile';
import { adminCommentReportRoutes } from './routes/admin/comment-reports';
import { adminPenaltyRoutes } from './routes/admin/penalties';
import { adminOAuthAppsRoutes } from './routes/admin/oauth-apps';
import { adminBadgeRoutes } from './routes/admin/badges';
import { adminSettingsRoutes } from './routes/admin/settings';
import { adminQQBotRoutes } from './routes/admin/qq-bot';
import { adminActivitiesRoutes } from './routes/admin/activities';
import { adminGalleryRoutes } from './routes/admin/gallery';
import { authRoutes } from './routes/auth';
import { creatorRoutes } from './routes/creator';
import { badgeRoutes } from './routes/badges';
import { publicActivitiesRoutes } from './routes/activities';
import { publicGalleryRoutes } from './routes/gallery';
import { publicPenaltyRoutes } from './routes/penalties';
import { publicGroupsRoutes } from './routes/groups';
import { metaRoutes } from './routes/meta';
import { qrcodeRoutes } from './routes/qrcode';
import { searchRoutes } from './routes/search';
import { publicSitesRoutes } from './routes/sites';
import { seoRoutes } from './routes/seo';
import { submissionsRoutes } from './routes/submissions';
import { oauthRoutes } from './routes/oauth';
import { openBadgeRoutes } from './routes/open-badges';
import { openDataRoutes } from './routes/open-data';
import { tagsRoutes } from './routes/tags';
import { uploadRoutes } from './routes/uploads';
import { userRoutes } from './routes/users';
import { qqBotWebhookRoutes } from './routes/qq-bot-webhook';
import {
  rescheduleQQBotDailyReport,
  scheduleGalleryRankings,
  stopGalleryRankings,
  stopQQBotDailyReport,
} from './services/qq-bot/scheduler';
import { startQQBotWS, stopQQBotWS } from './services/qq-bot/ws-client';
import { setMailConfigProvider } from './services/mail/mailer';
import { getStoredMailSettings } from './services/mail/settings';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const uploadsDir = join(publicDir, 'uploads');

export async function buildApp() {
  // 邮件发送配置：后台「邮件发送设置」（数据库）优先，环境变量兜底
  setMailConfigProvider(async () => {
    const settings = await getStoredMailSettings();
    if (!settings.apiKey) {
      return null;
    }
    return {
      apiKey: settings.apiKey,
      from: settings.from,
      fromName: settings.fromName,
      replyTo: settings.replyTo,
    };
  });

  if (!existsSync(uploadsDir)) {
    mkdirSync(uploadsDir, { recursive: true });
  }

  // 测试环境（fastify.inject）关闭请求日志，避免输出噪音
  // trustProxy 仅在反向代理部署（TRUST_PROXY=true）时开启，避免直连场景伪造 X-Forwarded-For 绕过 IP 限流
  const app = Fastify({ logger: env.nodeEnv !== 'test', trustProxy: env.trustProxy ? (process.env.TRUSTED_PROXIES || 'loopback').split(',').map(s=>s.trim()) : false });

  // 安全响应头：nosniff / frame-ancestors 等由 helmet 统一下发；
  // CSP 仅约束 API 域响应（前端静态资源由 Nginx 托管，其响应头在站点 Nginx 配置中设置）。
  // API 不渲染 HTML，CSP 主要作为深度防御兜底。
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // PlatformBadge 等组件使用内联 style 属性，需要 unsafe-inline
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: [],
      },
    },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });

  // Permissions-Policy：禁用高权限浏览器能力（站点无摄像头/麦克风/定位/支付需求）；
  // helmet v8 已移除该选项，改为手动下发
  app.addHook('onSend', async (_request, reply) => {
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  });

  // 跨域白名单：配置了 CORS_ORIGINS 时严格匹配；未配置时仅开发环境放行本机调试来源，生产拒绝跨域（同源部署无需跨域）
  await app.register(cors, {
    origin(origin, callback) {
      if (!origin) {
        return callback(null, true);
      }
      if (env.corsOrigins) {
        return callback(null, env.corsOrigins.includes(origin));
      }
      if (env.nodeEnv === 'development' && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  });
  await app.register(cookie);
  await app.register(jwt, {
    secret: env.jwtSecret,
    cookie: { cookieName: 'spaceport_token', signed: false },
  });
  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  });
  await app.register(fastifyStatic, {
    root: uploadsDir,
    prefix: '/uploads/',
  });

  registerErrorHandler(app);
  registerAuthPlugin(app);
  if (process.env.VISITOR_AUDIT_DB) await registerVisitorAudit(app, process.env.VISITOR_AUDIT_DB);
  // 维护模式闸门：需在业务路由注册前挂载，onRequest 阶段拦截非管理员请求
  registerMaintenanceGate(app);
  if (!process.env.VISITOR_AUDIT_DB) app.post('/api/visits', async (_,reply)=>reply.code(204).send());
  // 公开读接口限流：preHandler 阶段按端点家族 + IP 计数，防爬虫批量拉取
  app.addHook('preHandler', async (request) => {
    enforcePublicReadRateLimit(request);
  });

  registerTurnstile(app);
  app.get('/api/health', async () => ({ ok: true }));

  authRoutes(app);
  uploadRoutes(app);
  userRoutes(app);
  badgeRoutes(app);
  tagsRoutes(app);
  publicGroupsRoutes(app);
  qrcodeRoutes(app);
  publicSitesRoutes(app);
  publicActivitiesRoutes(app);
  publicGalleryRoutes(app);
  searchRoutes(app);
  metaRoutes(app);
  seoRoutes(app);
  submissionsRoutes(app);
  creatorRoutes(app);
  oauthRoutes(app);
  openBadgeRoutes(app);
  openDataRoutes(app);
  qqBotWebhookRoutes(app);
  adminTagsRoutes(app);
  adminRulesRoutes(app);
  adminDashboardRoutes(app);
  adminReviewRoutes(app);
  adminContentRoutes(app);
  adminActivitiesRoutes(app);
  adminGalleryRoutes(app);
  adminUsersRoutes(app);
  adminCommentReportRoutes(app);
  adminPenaltyRoutes(app);
  adminSettingsRoutes(app);
  adminQQBotRoutes(app);
  adminOAuthAppsRoutes(app);
  adminBadgeRoutes(app);
  publicPenaltyRoutes(app);

  // 每日数据日报调度：按后台配置的时间（上海时区）注册；失败不阻塞启动
  try {
    await rescheduleQQBotDailyReport();
  } catch (error) {
    app.log.error({ err: error }, 'QQ 机器人日报调度注册失败');
  }
  app.addHook('onClose', stopQQBotDailyReport);

  // 画廊榜单快照：每日 03:30（上海时区）生成周榜 + 月榜；测试环境内部自动跳过
  scheduleGalleryRankings();
  app.addHook('onClose', stopGalleryRankings);

  // QQ 群事件 WebSocket：实时捕获机器人所在群 openid（未配置/未启用时内部自动跳过）
  startQQBotWS(app.log);
  app.addHook('onClose', () => {
    stopQQBotWS();
  });

  return app;
}
