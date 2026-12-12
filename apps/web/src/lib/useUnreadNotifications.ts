import { useEffect, useState } from 'react';
import { api } from './api';
import type { AuthUser } from './auth';

/**
 * 通知已读状态变更的跨组件同步事件：
 * 通知中心「全部已读」/ 单条已读后广播，AppShell 铃铛监听并立即重拉未读数，
 * 避免引入全局状态库（零新依赖，与 lib/api.ts 的 onUnauthorized 事件模式一致）。
 */
export const NOTIFICATIONS_CHANGED_EVENT = 'spaceport:notifications-changed';

/** 通知中心标记已读后调用，通知铃铛等监听方立即刷新未读数 */
export function notifyNotificationsChanged(): void {
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
}

// 未读数轮询间隔：60s；另有 window focus 与登录成功即时刷新兜底
const POLL_INTERVAL_MS = 60_000;

/**
 * 铃铛未读通知数（仅登录态拉取）：
 * - 登录成功（user.id 变化）立即请求一次；
 * - 每 60s 轮询 + 窗口重新聚焦时刷新；
 * - 监听 NOTIFICATIONS_CHANGED_EVENT，通知中心已读操作后即时同步；
 * - 登出（user 为 null）清零并停止轮询、移除监听。
 */
export function useUnreadNotificationCount(user: AuthUser | null): number {
  const [count, setCount] = useState(0);
  const userId = user?.id ?? null;

  useEffect(() => {
    if (!userId) {
      setCount(0);
      return undefined;
    }
    let alive = true;
    const refresh = async () => {
      try {
        const res = await api.get<{ count: number }>('/api/users/me/notifications/unread-count');
        if (alive) setCount(Math.max(0, res.count));
      } catch {
        // 未读数拉取失败静默忽略（不打扰浏览），等待下一次轮询/聚焦刷新
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_INTERVAL_MS);
    const handleRefresh = () => void refresh();
    window.addEventListener('focus', handleRefresh);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', handleRefresh);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    };
  }, [userId]);

  // 登出瞬间即返回 0，不等待 effect 清理，避免红点闪现
  return userId ? count : 0;
}
