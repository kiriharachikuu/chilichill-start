import { useEffect, useState } from 'react';
import { BadgeCheck } from 'lucide-react';
import { api } from '../lib/api';

// 认证标识的批量取数：同一帧内出现的 uid 合并为一次请求，
// 避免画廊/榜单等列表页每个卡片各发一次查询
const pending = new Map<number, Set<(title: string) => void>>();
let flushScheduled = false;

function flushPending() {
  flushScheduled = false;
  const entries = [...pending.entries()];
  pending.clear();
  for (let i = 0; i < entries.length; i += 100) {
    const batch = entries.slice(i, i + 100);
    void api
      .get<Record<string, string>>('/api/creator/titles', {
        uids: batch.map(([uid]) => uid).join(','),
      })
      .then((data) => {
        for (const [uid, listeners] of batch) {
          listeners.forEach((fn) => fn(data?.[uid] ?? ''));
        }
      })
      .catch(() => {
        // 认证标识属于装饰信息，查询失败静默降级为不显示
      });
  }
}

interface CreatorMarkProps {
  uid?: number | null;
  /** 紧凑模式（卡片等窄场景）只显示图标，悬停提示认证头衔 */
  compact?: boolean;
}

export function CreatorMark({ uid, compact = false }: CreatorMarkProps) {
  const [title, setTitle] = useState('');

  useEffect(() => {
    setTitle('');
    if (!uid) return;
    if (!pending.has(uid)) pending.set(uid, new Set());
    const listeners = pending.get(uid)!;
    listeners.add(setTitle);
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(flushPending);
    }
    return () => {
      listeners.delete(setTitle);
    };
  }, [uid]);

  if (!title) return null;
  const label = `认证创作者 · ${title}`;

  if (compact) {
    return (
      <span
        className="inline-flex translate-y-px items-center align-baseline text-amber"
        title={label}
        aria-label={label}
        role="img"
      >
        <BadgeCheck className="h-3 w-3 fill-amber/20" aria-hidden="true" />
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[11px] font-bold text-amber"
      title={label}
    >
      <BadgeCheck className="h-3.5 w-3.5 fill-amber/15" aria-hidden="true" />
      {title}
    </span>
  );
}
