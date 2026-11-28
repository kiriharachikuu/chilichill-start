import { useState } from 'react';
import { Award, Lock } from 'lucide-react';
import type { BadgeWallItem } from '@spaceport/shared';
import { formatDateTime } from '../lib/format';
import BadgeDetailModal from './BadgeDetailModal';
import EmptyState from './EmptyState';

interface BadgeWallProps {
  items: BadgeWallItem[];
  /** true：展示未获得勋章（灰态+锁）；false：仅展示已获得 */
  showUnearned: boolean;
  loading?: boolean;
  emptyText?: string;
}

// 勋章墙共用组件：MePage（含未获得）与 SpacePage（仅已获得）复用
export default function BadgeWall({ items, showUnearned, loading = false, emptyText = '暂无勋章' }: BadgeWallProps) {
  const [selected, setSelected] = useState<BadgeWallItem | null>(null);
  const visible = showUnearned ? items : items.filter((item) => item.earned);

  if (loading) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {Array.from({ length: 5 }).map((_, index) => (
          <div key={index} className="h-40 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
        ))}
      </div>
    );
  }

  if (!visible.length) {
    return (
      <EmptyState
        title={emptyText}
        description="完成对应条件后，勋章会自动点亮在这里。"
        icon={Award}
      />
    );
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {visible.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setSelected(item)}
            className={`flex flex-col items-center gap-2 rounded-2xl border border-white/8 bg-white/[0.03] px-3 py-5 text-center transition hover:border-amber/40 hover:bg-white/[0.05] ${
              item.earned ? '' : 'opacity-50 grayscale'
            }`}
          >
            {/^https?:\/\//.test(item.icon) ? (
              <img src={item.icon} alt={item.name} className="h-12 w-12 rounded-xl object-cover" />
            ) : (
              <span className="text-4xl leading-none">{item.icon}</span>
            )}
            <span className="text-sm font-medium text-ink">{item.name}</span>
            {item.earned ? (
              <span className="text-[11px] text-muted">{formatDateTime(item.grantedAt)}</span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                <Lock className="h-3 w-3" /> 未获得
              </span>
            )}
          </button>
        ))}
      </div>
      <BadgeDetailModal item={selected} onClose={() => setSelected(null)} />
    </>
  );
}