import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../../prisma';
import { broadcastQQBotMessage } from './client';
import { broadcastQQBotFanMessage, resolveGroupQrcodeImage } from './fan-push';
import { getStoredQQBotSettings } from './settings';

export interface SubmissionNotifyInfo {
  entityType: string;
  entityLabel: string;
  mode: string;
  payload: unknown;
  submitterId: string;
}

// 投稿 payload 的标题字段：网站/画廊用 title，用户群用 name
function titleOf(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const data = payload as Record<string, unknown>;
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (title) {
    return title;
  }
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  return name || null;
}

export function buildSubmissionNotifyMessage(info: SubmissionNotifyInfo, submitter: string): string {
  const modeText = info.mode === 'UPDATE' ? '修改' : '新增';
  const title = titleOf(info.payload);
  return [
    `收到${modeText}投稿，请前往后台审核：`,
    `内容类型：${info.entityLabel}`,
    `标题：${title ?? '（无标题）'}`,
    `投稿人：${submitter}`,
  ].join('\n');
}

/**
 * 投稿后后台推送 QQ 机器人提醒：不阻塞接口响应，失败仅记日志
 * （群主动消息受平台频控，属 best-effort 提醒，不保证送达）。
 */
export function notifySubmissionInBackground(info: SubmissionNotifyInfo, log: FastifyBaseLogger): void {
  void (async () => {
    try {
      const settings = await getStoredQQBotSettings();
      if (!settings.enabled || !settings.notify.submission) {
        return;
      }

      const submitter = await prisma.user.findUnique({
        where: { id: info.submitterId },
        select: { nickname: true },
      });
      const content = buildSubmissionNotifyMessage(info, submitter?.nickname ?? '未知用户');
      const result = await broadcastQQBotMessage(content);

      if (result.ok) {
        log.info({ event: 'submission.notify', sent: result.sent }, '投稿提醒已推送');
      } else {
        log.warn({ event: 'submission.notify', error: result.error }, '投稿提醒推送失败');
      }
    } catch (error) {
      log.error({ event: 'submission.notify', error: String(error) }, '投稿提醒推送异常');
    }
  })();
}

// ===== 粉丝群上新推送（新粉丝群 / 新站点收录，发到勾选的粉丝群）=====

export interface NewGroupNotifyInfo {
  id: string;
  name: string;
  platform: string;
  type: string;
  description: string | null;
  groupNumber: string | null;
  joinUrl: string | null;
  qrcodeUrl: string | null;
}

export interface NewSiteNotifyInfo {
  id: string;
  title: string;
  description: string | null;
  url: string;
}

function truncateDescription(description: string | null): string | null {
  const text = (description ?? '').trim();
  if (!text) {
    return null;
  }
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

function siteLink(siteBaseUrl: string, path: string): string | null {
  return siteBaseUrl ? `${siteBaseUrl.replace(/\/+$/, '')}${path}` : null;
}

export function buildNewGroupMessage(info: NewGroupNotifyInfo, siteBaseUrl: string, withImage: boolean): string {
  const detail = siteLink(siteBaseUrl, `/groups/${info.id}`);
  return [
    `新粉丝群上架：${info.name}`,
    `平台：${info.platform}｜类型：${info.type}`,
    info.groupNumber ? `群号：${info.groupNumber}` : null,
    info.joinUrl ? `加群链接：${info.joinUrl}` : null,
    truncateDescription(info.description) ? `简介：${truncateDescription(info.description)}` : null,
    detail ? `空间站详情：${detail}` : null,
    withImage ? '扫码见图片' : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export function buildNewSiteMessage(info: NewSiteNotifyInfo, siteBaseUrl: string): string {
  const page = siteLink(siteBaseUrl, '/sites');
  return [
    `新站点收录：${info.title}`,
    truncateDescription(info.description) ? `简介：${truncateDescription(info.description)}` : null,
    `站点链接：${info.url}`,
    page ? `空间站页面：${page}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

// 批量审核聚合为一条消息，降低群主动消息频控消耗；最多列 10 条
export function buildNewGroupsBatchMessage(groups: NewGroupNotifyInfo[], siteBaseUrl: string): string {
  const lines = groups
    .slice(0, 10)
    .map((group) => `· ${group.name}${group.groupNumber ? `（群号 ${group.groupNumber}）` : ''}`);
  if (groups.length > 10) {
    lines.push('等');
  }
  const page = siteLink(siteBaseUrl, '/groups');
  return [`本次上新 ${groups.length} 个粉丝群：`, ...lines, page ? `空间站页面：${page}` : null]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export function buildNewSitesBatchMessage(sites: NewSiteNotifyInfo[], siteBaseUrl: string): string {
  const lines = sites.slice(0, 10).map((site) => `· ${site.title}`);
  if (sites.length > 10) {
    lines.push('等');
  }
  const page = siteLink(siteBaseUrl, '/sites');
  return [`本次上新 ${sites.length} 个站点：`, ...lines, page ? `空间站页面：${page}` : null]
    .filter((line): line is string => line !== null)
    .join('\n');
}

/** 新粉丝群审核通过后推送：不阻塞接口响应，失败仅记日志（best-effort，受平台频控） */
export function notifyNewGroupInBackground(info: NewGroupNotifyInfo, log: FastifyBaseLogger): void {
  void (async () => {
    try {
      const settings = await getStoredQQBotSettings();
      if (!settings.enabled || !settings.notify.newGroup) {
        return;
      }
      const image = await resolveGroupQrcodeImage(info.qrcodeUrl, settings.siteBaseUrl);
      const content = buildNewGroupMessage(info, settings.siteBaseUrl, image !== null);
      const result = await broadcastQQBotFanMessage(content, image);
      if (result.ok) {
        log.info({ event: 'new-group.notify', sent: result.sent }, '新粉丝群推送已发送');
      } else {
        log.warn({ event: 'new-group.notify', error: result.error }, '新粉丝群推送失败');
      }
    } catch (error) {
      log.error({ event: 'new-group.notify', error: String(error) }, '新粉丝群推送异常');
    }
  })();
}

/** 新站点收录审核通过后推送：不阻塞接口响应，失败仅记日志 */
export function notifyNewSiteInBackground(info: NewSiteNotifyInfo, log: FastifyBaseLogger): void {
  void (async () => {
    try {
      const settings = await getStoredQQBotSettings();
      if (!settings.enabled || !settings.notify.newSite) {
        return;
      }
      const content = buildNewSiteMessage(info, settings.siteBaseUrl);
      const result = await broadcastQQBotFanMessage(content);
      if (result.ok) {
        log.info({ event: 'new-site.notify', sent: result.sent }, '新站点推送已发送');
      } else {
        log.warn({ event: 'new-site.notify', error: result.error }, '新站点推送失败');
      }
    } catch (error) {
      log.error({ event: 'new-site.notify', error: String(error) }, '新站点推送异常');
    }
  })();
}

/** 批量审核通过的新粉丝群聚合推送（纯文本，不带二维码图） */
export function notifyNewGroupsBatchInBackground(groups: NewGroupNotifyInfo[], log: FastifyBaseLogger): void {
  if (groups.length === 0) {
    return;
  }
  void (async () => {
    try {
      const settings = await getStoredQQBotSettings();
      if (!settings.enabled || !settings.notify.newGroup) {
        return;
      }
      const content = buildNewGroupsBatchMessage(groups, settings.siteBaseUrl);
      const result = await broadcastQQBotFanMessage(content);
      if (result.ok) {
        log.info({ event: 'new-group.notify', sent: result.sent, count: groups.length }, '新粉丝群批量推送已发送');
      } else {
        log.warn({ event: 'new-group.notify', error: result.error }, '新粉丝群批量推送失败');
      }
    } catch (error) {
      log.error({ event: 'new-group.notify', error: String(error) }, '新粉丝群批量推送异常');
    }
  })();
}

/** 批量审核通过的新站点聚合推送 */
export function notifyNewSitesBatchInBackground(sites: NewSiteNotifyInfo[], log: FastifyBaseLogger): void {
  if (sites.length === 0) {
    return;
  }
  void (async () => {
    try {
      const settings = await getStoredQQBotSettings();
      if (!settings.enabled || !settings.notify.newSite) {
        return;
      }
      const content = buildNewSitesBatchMessage(sites, settings.siteBaseUrl);
      const result = await broadcastQQBotFanMessage(content);
      if (result.ok) {
        log.info({ event: 'new-site.notify', sent: result.sent, count: sites.length }, '新站点批量推送已发送');
      } else {
        log.warn({ event: 'new-site.notify', error: result.error }, '新站点批量推送失败');
      }
    } catch (error) {
      log.error({ event: 'new-site.notify', error: String(error) }, '新站点批量推送异常');
    }
  })();
}

export interface CommentReportNotifyInfo {
  reporterNickname: string;
  commentContent: string;
  commentUserNickname: string | null;
  reason: string;
}

export function buildCommentReportNotifyMessage(info: CommentReportNotifyInfo): string {
  // 推送里截断长评论，避免群消息过长被平台截断
  const comment =
    info.commentContent.length > 60 ? `${info.commentContent.slice(0, 60)}…` : info.commentContent;
  return [
    '收到评论举报，请前往后台处理：',
    `举报人：${info.reporterNickname}`,
    info.commentUserNickname ? `评论作者：${info.commentUserNickname}` : null,
    `评论内容：${comment}`,
    `举报理由：${info.reason}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

/**
 * 评论举报后后台推送 QQ 机器人提醒：不阻塞接口响应，失败仅记日志。
 */
export function notifyCommentReportInBackground(info: CommentReportNotifyInfo, log: FastifyBaseLogger): void {
  void (async () => {
    try {
      const settings = await getStoredQQBotSettings();
      if (!settings.enabled || !settings.notify.report) {
        return;
      }

      const content = buildCommentReportNotifyMessage(info);
      const result = await broadcastQQBotMessage(content);

      if (result.ok) {
        log.info({ event: 'comment-report.notify', sent: result.sent }, '评论举报提醒已推送');
      } else {
        log.warn({ event: 'comment-report.notify', error: result.error }, '评论举报提醒推送失败');
      }
    } catch (error) {
      log.error({ event: 'comment-report.notify', error: String(error) }, '评论举报提醒推送异常');
    }
  })();
}
