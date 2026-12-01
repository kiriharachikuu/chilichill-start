import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../../prisma';
import { fetchQQBotGroupInfo, sendQQBotGroupPassiveReply } from './client';

const GROUP_CAPTURE_EVENTS = new Set(['GROUP_ADD_ROBOT', 'GROUP_AT_MESSAGE_CREATE']);

const FIRST_CAPTURE_REPLY = '本群已接入 Chilichill 上新推送候选列表，管理员可在后台勾选开启推送';

/**
 * 处理群相关事件（WS 与 webhook 共用，upsert 幂等）：
 * - GROUP_ADD_ROBOT / GROUP_AT_MESSAGE_CREATE：捕获群 openid 入库；
 *   首次捕获且为 @ 事件时被动回复确认（带 msg_id，不占主动消息额度）
 * - GROUP_DEL_ROBOT：机器人被移出群，删除记录
 */
export async function handleQQBotGroupEvent(
  eventType: string,
  data: Record<string, unknown>,
  log: FastifyBaseLogger,
): Promise<void> {
  const groupOpenId = typeof data.group_openid === 'string' ? data.group_openid : '';
  if (!groupOpenId) {
    return;
  }

  if (GROUP_CAPTURE_EVENTS.has(eventType)) {
    const existing = await prisma.botBoundGroup.findUnique({
      where: { groupOpenId },
      select: { id: true, name: true },
    });
    // 群名为 best-effort 补充：群信息接口仅白名单机器人可用，失败不影响入库
    let name = existing?.name ?? null;
    if (!name) {
      const info = await fetchQQBotGroupInfo(groupOpenId);
      if (info.ok && info.groupName) {
        name = info.groupName;
      }
    }
    await prisma.botBoundGroup.upsert({
      where: { groupOpenId },
      create: { groupOpenId, name, source: eventType },
      update: { source: eventType, lastSeenAt: new Date() },
    });
    log.info({ event: 'qq-bot.group-captured', groupOpenId, eventType, firstCapture: !existing }, '捕获群 OpenID');

    if (!existing && eventType === 'GROUP_AT_MESSAGE_CREATE' && typeof data.id === 'string' && data.id) {
      const reply = await sendQQBotGroupPassiveReply(groupOpenId, data.id, FIRST_CAPTURE_REPLY);
      if (!reply.ok) {
        log.warn({ event: 'qq-bot.group-capture-reply', groupOpenId, error: reply.error }, '首次捕获确认回复失败');
      }
    }
    return;
  }

  if (eventType === 'GROUP_DEL_ROBOT') {
    await prisma.botBoundGroup.deleteMany({ where: { groupOpenId } });
    log.info({ event: 'qq-bot.group-removed', groupOpenId }, '机器人被移出群，已删除群记录');
  }
}
