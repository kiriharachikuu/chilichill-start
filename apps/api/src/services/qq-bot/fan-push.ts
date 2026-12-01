import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prisma } from '../../prisma';
import {
  sendQQBotGroupMessage,
  sendQQBotGroupRichMessage,
  uploadQQBotGroupImage,
  type QQBotBroadcastResult,
  type QQBotSendResult,
} from './client';
import { getStoredQQBotSettings } from './settings';

const uploadsRoot = resolve(fileURLToPath(new URL('../../../public/uploads', import.meta.url)));

/** 粉丝推送图片源：本地 uploads 文件（转 base64 上传）或可公网访问的 URL */
export type FanPushImage = { kind: 'local'; filePath: string } | { kind: 'url'; url: string };

/**
 * 解析群二维码图片源：
 * - /uploads/... → 本地文件（不存在或越界返回 null）
 * - http(s):// 绝对地址 → URL 直传
 * - 其他相对路径且配置了 siteBaseUrl → 拼接为绝对 URL
 * - 其余情况返回 null（跳过图片，仅发文本）
 */
export async function resolveGroupQrcodeImage(
  qrcodeUrl: string | null | undefined,
  siteBaseUrl: string,
): Promise<FanPushImage | null> {
  const url = (qrcodeUrl ?? '').trim();
  if (!url) {
    return null;
  }
  if (url.startsWith('/uploads/')) {
    const filePath = resolve(join(uploadsRoot, url.slice('/uploads/'.length)));
    if (filePath !== uploadsRoot && !filePath.startsWith(uploadsRoot + sep)) {
      return null;
    }
    try {
      await readFile(filePath);
      return { kind: 'local', filePath };
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(url)) {
    return { kind: 'url', url };
  }
  if (siteBaseUrl) {
    return { kind: 'url', url: `${siteBaseUrl.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}` };
  }
  return null;
}

async function sendToGroup(groupOpenId: string, content: string, image: FanPushImage | null): Promise<QQBotSendResult> {
  if (image) {
    // 富媒体：素材按群隔离，每群各上传一次；任一环节失败降级纯文本，保证文字信息仍送达
    const source =
      image.kind === 'local'
        ? { fileData: (await readFile(image.filePath)).toString('base64') }
        : { url: image.url };
    const uploaded = await uploadQQBotGroupImage(groupOpenId, source);
    if (uploaded.ok && uploaded.fileInfo) {
      const rich = await sendQQBotGroupRichMessage(groupOpenId, content, uploaded.fileInfo);
      if (rich.ok) {
        return rich;
      }
    }
  }
  return sendQQBotGroupMessage(groupOpenId, content);
}

/** 向指定群单发一条上新消息（后台测试推送指定目标用），不影响勾选状态 */
export async function sendQQBotFanMessageToGroup(
  groupOpenId: string,
  content: string,
  image?: FanPushImage | null,
): Promise<QQBotBroadcastResult> {
  const settings = await getStoredQQBotSettings();
  if (!settings.appId || !settings.appSecret) {
    return { ok: false, sent: [], error: '请先填写 QQ 机器人 AppID 与 AppSecret' };
  }
  try {
    const result = await sendToGroup(groupOpenId, content, image ?? null);
    return {
      ok: result.ok,
      sent: result.ok ? [`群 ${groupOpenId}`] : [],
      error: result.error,
    };
  } catch (error) {
    return { ok: false, sent: [], error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300) };
  }
}

/**
 * 向后台勾选的粉丝群（BotBoundGroup.fanPushEnabled）广播同一条上新消息。
 * 与 broadcastQQBotMessage（管理提醒目标）互不影响；任一成功即视为 ok。
 */
export async function broadcastQQBotFanMessage(
  content: string,
  image?: FanPushImage | null,
): Promise<QQBotBroadcastResult> {
  const settings = await getStoredQQBotSettings();
  if (!settings.appId || !settings.appSecret) {
    return { ok: false, sent: [], error: '请先填写 QQ 机器人 AppID 与 AppSecret' };
  }

  const groups = await prisma.botBoundGroup.findMany({
    where: { fanPushEnabled: true },
    select: { groupOpenId: true, name: true },
  });
  if (groups.length === 0) {
    return { ok: false, sent: [], error: '请先在群列表勾选粉丝推送群' };
  }

  const results = await Promise.all(
    groups.map(async (group) => {
      try {
        return await sendToGroup(group.groupOpenId, content, image ?? null);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300) };
      }
    }),
  );
  const sent = results
    .map((result, index) => (result.ok ? `群 ${groups[index]!.name || groups[index]!.groupOpenId}` : ''))
    .filter(Boolean);
  const firstError = results.find((result) => !result.ok)?.error;
  return { ok: sent.length > 0, sent, error: firstError };
}
