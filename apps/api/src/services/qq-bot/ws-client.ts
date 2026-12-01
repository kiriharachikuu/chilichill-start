import WebSocket from 'ws';
import type { FastifyBaseLogger } from 'fastify';
import { fetchQQBotGatewayUrl, getQQBotAccessToken, invalidateQQBotTokenCache } from './client';
import { handleQQBotGroupEvent } from './events';
import { getStoredQQBotSettings } from './settings';

// ===== QQ 官方机器人 WebSocket 事件通道（api-v2）=====
// 实时接收群事件（GROUP_ADD_ROBOT / GROUP_AT_MESSAGE_CREATE / GROUP_DEL_ROBOT），
// 自动捕获群 openid，无需在开放平台配置回调地址。平台侧 webhook 与 WS 二选一。
// 协议：op 10 Hello（心跳间隔）→ op 2 Identify → op 0 Dispatch（s 为序号）；
// op 1 心跳 / op 11 ACK；op 7 Reconnect / op 9 Invalid Session → 重连（不做 resume）。

// GROUP_AND_C2C_EVENT：群聊与 C2C 事件订阅位
const GROUP_AND_C2C_EVENT_INTENT = 1 << 25;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const DEFAULT_HEARTBEAT_MS = 30_000;

interface WsPayload {
  op?: number;
  d?: unknown;
  s?: number;
  t?: string;
}

let socket: WebSocket | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let running = false;
let connecting = false;
let logger: FastifyBaseLogger | null = null;
let lastSeq: number | null = null;
let reconnectDelay = RECONNECT_BASE_MS;
// 诊断状态：供后台查看连接/鉴权/事件接收情况
let readyAt: number | null = null;
let lastEventType: string | null = null;
let lastEventAt: number | null = null;
let lastError: string | null = null;
let lastErrorAt: number | null = null;

function recordError(reason: string): void {
  lastError = reason.slice(0, 300);
  lastErrorAt = Date.now();
}

export interface QQBotWSStatus {
  running: boolean;
  connected: boolean;
  readyAt: string | null;
  lastEventType: string | null;
  lastEventAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

/** 当前 WS 连接诊断状态（后台展示用） */
export function getQQBotWSStatus(): QQBotWSStatus {
  return {
    running,
    connected: socket !== null && socket.readyState === WebSocket.OPEN,
    readyAt: readyAt ? new Date(readyAt).toISOString() : null,
    lastEventType,
    lastEventAt: lastEventAt ? new Date(lastEventAt).toISOString() : null,
    lastError,
    lastErrorAt: lastErrorAt ? new Date(lastErrorAt).toISOString() : null,
  };
}

function clearTimers(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(reason: string): void {
  if (!running || reconnectTimer) {
    return;
  }
  const delay = reconnectDelay;
  // 通用「连接已关闭」不覆盖更具体的错误（如 op9 会话失效、取 token 失败）
  if (reason !== '连接已关闭' || !lastError) {
    recordError(reason);
  }
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  logger?.warn({ event: 'qq-bot.ws.reconnect', reason, delayMs: delay }, 'QQ 机器人 WebSocket 将重连');
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
  reconnectTimer.unref();
}

function startHeartbeat(intervalMs: number): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
  }
  const interval = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_HEARTBEAT_MS;
  heartbeatTimer = setInterval(() => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ op: 1, d: lastSeq }));
    }
  }, interval);
  heartbeatTimer.unref();
}

function handlePayload(ws: WebSocket, token: string, raw: WebSocket.RawData): void {
  let payload: WsPayload;
  try {
    payload = JSON.parse(raw.toString()) as WsPayload;
  } catch {
    logger?.warn({ event: 'qq-bot.ws.bad-payload' }, 'QQ 机器人 WebSocket 收到非 JSON 报文');
    return;
  }

  switch (payload.op) {
    case 10: {
      // Hello：启动心跳并发送 Identify
      const d = (payload.d ?? {}) as Record<string, unknown>;
      startHeartbeat(Number(d.heartbeat_interval));
      ws.send(
        JSON.stringify({
          op: 2,
          d: { token: `QQBot ${token}`, intents: GROUP_AND_C2C_EVENT_INTENT, shard: [0, 1] },
        }),
      );
      break;
    }
    case 0: {
      if (typeof payload.s === 'number') {
        lastSeq = payload.s;
      }
      if (payload.t === 'READY') {
        reconnectDelay = RECONNECT_BASE_MS;
        readyAt = Date.now();
        lastError = null;
        lastErrorAt = null;
        const d = (payload.d ?? {}) as Record<string, unknown>;
        const user = (d.user ?? {}) as Record<string, unknown>;
        logger?.info({ event: 'qq-bot.ws.ready', username: user.username }, 'QQ 机器人 WebSocket 已就绪');
        break;
      }
      if (payload.t) {
        lastEventType = payload.t;
        lastEventAt = Date.now();
      }
      if (payload.t && logger) {
        const d = (payload.d ?? {}) as Record<string, unknown>;
        const log = logger;
        void handleQQBotGroupEvent(payload.t, d, log).catch((error) => {
          log.error({ event: 'qq-bot.ws.event', type: payload.t, err: error }, 'QQ 机器人 WebSocket 事件处理失败');
        });
      }
      break;
    }
    case 11:
      // Heartbeat ACK：无需处理
      break;
    case 7:
      logger?.info({ event: 'qq-bot.ws.reconnect-requested' }, 'QQ 平台要求重连');
      ws.close();
      break;
    case 9:
      // Invalid Session：token 可能失效，清缓存后重连重新 Identify
      invalidateQQBotTokenCache();
      recordError('会话失效（op9）：Identify 鉴权被拒，请检查 AppID/AppSecret 与事件订阅权限');
      logger?.warn({ event: 'qq-bot.ws.invalid-session' }, 'QQ 机器人 WebSocket 会话失效，清 token 缓存重连');
      ws.close();
      break;
    default:
      break;
  }
}

async function connect(): Promise<void> {
  if (!running || connecting) {
    return;
  }
  connecting = true;
  try {
    const settings = await getStoredQQBotSettings();
    if (!settings.enabled || !settings.appId || !settings.appSecret) {
      running = false;
      recordError('机器人未启用或未配置 AppID/AppSecret，WebSocket 未启动');
      logger?.info({ event: 'qq-bot.ws.skip' }, 'QQ 机器人未启用或未配置，WebSocket 不启动');
      return;
    }

    const gateway = await fetchQQBotGatewayUrl();
    if (!gateway.ok || !gateway.url) {
      scheduleReconnect(gateway.error ?? '获取接入地址失败');
      return;
    }
    const token = await getQQBotAccessToken();

    const ws = new WebSocket(gateway.url);
    socket = ws;
    ws.on('message', (raw) => handlePayload(ws, token, raw));
    ws.on('error', (error) => {
      recordError(error instanceof Error ? error.message : String(error));
      logger?.warn({ event: 'qq-bot.ws.error', err: error }, 'QQ 机器人 WebSocket 连接错误');
    });
    ws.on('close', () => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (socket === ws) {
        socket = null;
      }
      scheduleReconnect('连接已关闭');
    });
  } catch (error) {
    scheduleReconnect(error instanceof Error ? error.message : String(error));
  } finally {
    connecting = false;
  }
}

/** 启动 WS 长连接（仅当机器人启用且已配置才真正连接）；重复调用先停旧连接 */
export function startQQBotWS(log: FastifyBaseLogger): void {
  stopQQBotWS();
  logger = log;
  running = true;
  lastSeq = null;
  reconnectDelay = RECONNECT_BASE_MS;
  readyAt = null;
  lastEventType = null;
  lastEventAt = null;
  lastError = null;
  lastErrorAt = null;
  void connect();
}

export function stopQQBotWS(): void {
  running = false;
  clearTimers();
  const ws = socket;
  socket = null;
  if (ws) {
    ws.removeAllListeners();
    try {
      ws.close();
    } catch {
      // 忽略关闭异常
    }
  }
}

/** 设置保存后重启连接（appId/secret/enabled 可能变化） */
export function restartQQBotWS(): void {
  if (!logger) {
    return;
  }
  startQQBotWS(logger);
}
