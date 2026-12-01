import type { FastifyInstance } from 'fastify';
import { QQ_BOT_SECRET_KEEP, qqBotSettingsSchema, type QQBotSettings } from '@spaceport/shared';
import { z } from 'zod';
import { HttpError } from '../../lib/errors';
import { prisma } from '../../prisma';
import {
  broadcastQQBotMessage,
  fetchQQBotGuildChannels,
  fetchQQBotGuilds,
} from '../../services/qq-bot/client';
import { broadcastQQBotFanMessage, sendQQBotFanMessageToGroup } from '../../services/qq-bot/fan-push';
import {
  buildCommentReportNotifyMessage,
  buildNewGroupMessage,
  buildNewSiteMessage,
  buildSubmissionNotifyMessage,
} from '../../services/qq-bot/notify';
import { buildDailyReportMessage, rescheduleQQBotDailyReport } from '../../services/qq-bot/scheduler';
import {
  getStoredQQBotSettings,
  saveStoredQQBotSettings,
  type StoredQQBotSettings,
} from '../../services/qq-bot/settings';
import { getQQBotWSStatus, restartQQBotWS } from '../../services/qq-bot/ws-client';

// 对外输出时用哨兵值替换 AppSecret 明文，前端保存时原样带回表示「保留现有值」
function maskQQBotSettings(stored: StoredQQBotSettings): QQBotSettings {
  return {
    appId: stored.appId,
    appSecret: stored.appSecret ? QQ_BOT_SECRET_KEEP : '',
    groupOpenId: stored.groupOpenId,
    channelId: stored.channelId,
    enabled: stored.enabled,
    notify: stored.notify,
    dailyReportTime: stored.dailyReportTime,
    siteBaseUrl: stored.siteBaseUrl,
  };
}

function serializeBoundGroup(item: {
  groupOpenId: string;
  name: string | null;
  source: string;
  fanPushEnabled: boolean;
  lastSeenAt: Date;
}) {
  return {
    groupOpenId: item.groupOpenId,
    name: item.name,
    source: item.source,
    fanPushEnabled: item.fanPushEnabled,
    lastSeenAt: item.lastSeenAt,
  };
}

// QQ 机器人独立管理页接口：基础配置 / 管理提醒目标 / 粉丝群上新推送目标
export function adminQQBotRoutes(app: FastifyInstance) {
  app.get('/api/admin/qq-bot', { preHandler: [app.requireAdmin] }, async () => {
    const stored = await getStoredQQBotSettings();
    return { item: maskQQBotSettings(stored) };
  });

  app.put('/api/admin/qq-bot', { preHandler: [app.requireAdmin] }, async (request) => {
    const input = qqBotSettingsSchema.parse(request.body ?? {});
    const existing = await getStoredQQBotSettings();

    // AppSecret 传 __KEEP__ 表示沿用现有值，避免明文在前后端往返。
    // QQ 的 AppSecret 为任意字符串（官方算法对其 UTF-8 字节翻倍扩展后取 32 字节作
    // Ed25519 种子），不做格式假设，仅要求非空。
    const appSecret = input.appSecret === QQ_BOT_SECRET_KEEP ? existing.appSecret : input.appSecret;
    if (!appSecret) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'AppSecret 不能为空');
    }
    // 启用校验放宽：管理提醒目标（群/子频道）与已勾选的粉丝推送群满足其一即可
    if (input.enabled && !input.groupOpenId && !input.channelId) {
      const fanGroupCount = await prisma.botBoundGroup.count({ where: { fanPushEnabled: true } });
      if (fanGroupCount === 0) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '启用前请填写管理提醒目标（群 OpenID / 子频道 ID），或勾选至少一个粉丝推送群',
        );
      }
    }

    const item = await saveStoredQQBotSettings({
      appId: input.appId,
      appSecret,
      groupOpenId: input.groupOpenId,
      channelId: input.channelId,
      enabled: input.enabled,
      notify: input.notify,
      dailyReportTime: input.dailyReportTime,
      siteBaseUrl: input.siteBaseUrl,
    });
    // 日报时间/开关可能变化：重建调度；凭证/启用状态可能变化：重连 WebSocket
    await rescheduleQQBotDailyReport();
    restartQQBotWS();
    return { item };
  });

  // 测试推送：用已保存的配置发送指定类型的文案（any 成功即 ok）。
  // 显式测试不受 notify 开关限制，便于开启前预览；日报为当前真实统计数据。
  // newGroup/newSite 走粉丝群通道（勾选的粉丝群），其余走管理提醒通道。
  const qqBotTestSchema = z.object({
    type: z.enum(['general', 'submission', 'report', 'daily', 'newGroup', 'newSite']).default('general'),
    // 粉丝推送测试可指定单个群 OpenID；留空则广播到所有勾选「上新推送」的群
    groupOpenId: z.string().trim().max(128, '群 OpenID 过长').optional(),
  });
  app.post('/api/admin/qq-bot/test', { preHandler: [app.requireAdmin] }, async (request) => {
    const { type, groupOpenId } = qqBotTestSchema.parse(request.body ?? {});
    const settings = await getStoredQQBotSettings();
    const sendFan = (content: string) =>
      groupOpenId ? sendQQBotFanMessageToGroup(groupOpenId, content) : broadcastQQBotFanMessage(content);

    if (type === 'newGroup') {
      const content = buildNewGroupMessage(
        {
          id: 'demo',
          name: '示例粉丝群',
          platform: 'QQ',
          type: '粉丝群',
          description: '这是一条新粉丝群上架的测试推送',
          groupNumber: '123456789',
          joinUrl: 'https://qm.qq.com/demo',
          qrcodeUrl: null,
        },
        settings.siteBaseUrl,
        false,
      );
      return sendFan(content);
    }
    if (type === 'newSite') {
      const content = buildNewSiteMessage(
        {
          id: 'demo',
          title: '示例站点',
          description: '这是一条新站点收录的测试推送',
          url: 'https://example.com',
        },
        settings.siteBaseUrl,
      );
      return sendFan(content);
    }

    let content: string;
    switch (type) {
      case 'submission':
        content = buildSubmissionNotifyMessage(
          { entityType: 'GROUP', entityLabel: '用户群', mode: 'CREATE', payload: { name: '示例群聊' }, submitterId: '' },
          '测试用户',
        );
        break;
      case 'report':
        content = buildCommentReportNotifyMessage({
          reporterNickname: '测试用户',
          commentContent: '这是一条测试举报的评论内容',
          commentUserNickname: '示例作者',
          reason: '测试举报理由',
        });
        break;
      case 'daily':
        content = await buildDailyReportMessage();
        break;
      default:
        content = '这是一条测试消息：QQ 机器人投稿提醒已配置成功。';
    }
    return broadcastQQBotMessage(content);
  });

  // 机器人已加入的频道列表，供「频道子频道 ID」下拉选择
  app.get('/api/admin/qq-bot/guilds', { preHandler: [app.requireAdmin] }, async () => {
    return fetchQQBotGuilds();
  });

  // 指定频道下的文字子频道列表（type 0），与上一接口配合完成两级选择
  app.get('/api/admin/qq-bot/guilds/:guildId/channels', { preHandler: [app.requireAdmin] }, async (request) => {
    const { guildId } = request.params as { guildId: string };
    return fetchQQBotGuildChannels(guildId);
  });

  // WebSocket 连接诊断：排查「拉群后捕获不到群 OpenID」（未启用/鉴权失败/平台未下发事件）
  app.get('/api/admin/qq-bot/ws-status', { preHandler: [app.requireAdmin] }, async () => {
    const settings = await getStoredQQBotSettings();
    return { enabled: settings.enabled, ...getQQBotWSStatus() };
  });

  // 已捕获的群列表（WebSocket/webhook 事件自动记录 + 手动录入），供管理目标下拉与粉丝推送勾选
  app.get('/api/admin/qq-bot/groups', { preHandler: [app.requireAdmin] }, async () => {
    const items = await prisma.botBoundGroup.findMany({ orderBy: [{ lastSeenAt: 'desc' }] });
    return { items: items.map(serializeBoundGroup) };
  });

  // 勾选/取消粉丝群上新推送
  const fanPushSchema = z.object({ fanPushEnabled: z.boolean() });
  app.patch<{ Params: { groupOpenId: string } }>(
    '/api/admin/qq-bot/groups/:groupOpenId',
    { preHandler: [app.requireAdmin] },
    async (request) => {
      const { fanPushEnabled } = fanPushSchema.parse(request.body ?? {});
      const { groupOpenId } = request.params;
      const existing = await prisma.botBoundGroup.findUnique({ where: { groupOpenId } });
      if (!existing) {
        throw new HttpError(404, 'NOT_FOUND', '该群尚未被捕获，请先让机器人入群或手动录入');
      }
      const item = await prisma.botBoundGroup.update({
        where: { groupOpenId },
        data: { fanPushEnabled },
      });
      return { item: serializeBoundGroup(item) };
    },
  );

  // 手动录入群 OpenID（兜底：从平台数据下载等渠道获取）；不改动已有群的推送勾选
  const manualGroupSchema = z.object({
    groupOpenId: z.string().trim().min(1, '群 OpenID 不能为空').max(128, '群 OpenID 过长'),
    name: z.string().trim().max(100, '群名称过长').optional(),
  });
  app.post('/api/admin/qq-bot/groups', { preHandler: [app.requireAdmin] }, async (request) => {
    const input = manualGroupSchema.parse(request.body ?? {});
    const item = await prisma.botBoundGroup.upsert({
      where: { groupOpenId: input.groupOpenId },
      update: input.name ? { name: input.name } : {},
      create: { groupOpenId: input.groupOpenId, name: input.name ?? null, source: 'MANUAL' },
    });
    return { item: serializeBoundGroup(item) };
  });

  app.delete<{ Params: { groupOpenId: string } }>(
    '/api/admin/qq-bot/groups/:groupOpenId',
    { preHandler: [app.requireAdmin] },
    async (request) => {
      await prisma.botBoundGroup.deleteMany({ where: { groupOpenId: request.params.groupOpenId } });
      return { ok: true };
    },
  );
}
