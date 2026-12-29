import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Heart, RefreshCw, Trophy } from 'lucide-react';
import { spaceHref, type GalleryRankingResponse } from '@spaceport/shared';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import SectionHeading from '../components/SectionHeading';

type PeriodKey = 'weekly' | 'monthly';

// 二创榜单（公开）：周榜/月榜切换写 URL ?period=，可分享；点击作品走画廊 focus 定位
export default function RankingsPage() {
  const [params, setParams] = useSearchParams();
  const period: PeriodKey = params.get('period') === 'monthly' ? 'monthly' : 'weekly';

  const [data, setData] = useState<GalleryRankingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setFailed(false);
    api
      .get<GalleryRankingResponse>('/api/gallery/rankings', { period })
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        setData(res);
      })
      .catch(() => {
        if (seq !== requestSeqRef.current) return;
        setFailed(true);
        setData(null);
      })
      .finally(() => {
        if (seq === requestSeqRef.current) setLoading(false);
      });
  }, [period, reloadKey]);

  const switchPeriod = (next: PeriodKey) => {
    if (next === period) return;
    const query = new URLSearchParams(params);
    if (next === 'weekly') query.delete('period');
    else query.set('period', next);
    setParams(query);
  };

  const items = data?.items ?? [];
  const likeLabel = period === 'weekly' ? '本周获赞' : '本月获赞';

  const pillClass = (active: boolean) =>
    `rounded-full border px-4 py-1.5 text-xs font-bold transition-colors ${
      active
        ? 'border-amber bg-amber-50 text-amber-600'
        : 'border-space-200 bg-white text-muted hover:border-amber hover:text-ink'
    }`;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:py-10">
      <SectionHeading
        eyebrow="Fan Art Charts"
        title="二创榜单"
        description="按周期统计画廊作品的获赞表现，榜单每日更新。"
        action={
          <div className="flex items-center gap-1.5" role="group" aria-label="榜单周期">
            <button type="button" onClick={() => switchPeriod('weekly')} className={pillClass(period === 'weekly')} aria-pressed={period === 'weekly'}>
              周榜
            </button>
            <button type="button" onClick={() => switchPeriod('monthly')} className={pillClass(period === 'monthly')} aria-pressed={period === 'monthly'}>
              月榜
            </button>
          </div>
        }
      />

      {data?.periodKey ? (
        <p className="mt-4 text-xs text-muted">
          统计周期 <span className="font-mono font-bold text-ink">{data.periodKey}</span>
          {data.generatedAt ? <> · 更新于 {formatDate(data.generatedAt)}</> : null}
        </p>
      ) : null}

      <div className="mt-6">
        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="h-20 animate-pulse border border-space-200 bg-space-100" />
            ))}
          </div>
        ) : failed ? (
          <EmptyState
            icon={RefreshCw}
            title="榜单加载失败"
            description="网络似乎出了点问题，稍后再试试吧"
            action={
              <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
                重试
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={Trophy}
            title="本期榜单还没有数据"
            description="榜单每日更新，统计周期内作品的获赞表现；新周期开始后稍后再来看看。"
          />
        ) : (
          <ol className="space-y-3">
            {items.map(({ rank, likeCount, image }) => (
              <li
                key={image.id}
                className={`flex items-center gap-3 border bg-white p-3 transition-colors hover:border-amber sm:gap-4 sm:p-4 ${
                  rank <= 3 ? 'border-amber/60' : 'border-space-200'
                }`}
              >
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center border font-mono text-sm font-black ${
                    rank === 1
                      ? 'border-ink bg-amber text-white'
                      : rank <= 3
                        ? 'border-amber bg-amber-50 text-amber-600'
                        : 'border-space-200 bg-space-50 text-muted'
                  }`}
                  aria-label={`第 ${rank} 名`}
                >
                  {rank}
                </span>
                <Link
                  to={`/gallery?focus=${image.id}`}
                  className="block h-14 w-14 shrink-0 overflow-hidden border border-space-200 bg-space-100"
                  aria-label={image.title ? `查看作品「${image.title}」` : '查看作品详情'}
                >
                  <img src={image.imageUrl} alt={image.title || '画廊作品'} loading="lazy" className="h-full w-full object-cover" />
                </Link>
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/gallery?focus=${image.id}`}
                    className="block truncate text-sm font-extrabold text-ink transition-colors hover:text-amber"
                  >
                    {image.title || '未命名作品'}
                  </Link>
                  {image.uploader ? (
                    <Link
                      to={spaceHref(image.uploader.uid)}
                      className="mt-0.5 block w-fit max-w-full truncate text-xs text-muted transition-colors hover:text-amber"
                    >
                      @{image.uploader.nickname}<CreatorMark compact uid={image.uploader.uid}/>
                    </Link>
                  ) : (
                    <p className="mt-0.5 text-xs text-muted">粉丝投稿</p>
                  )}
                </div>
                <span className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="inline-flex items-center gap-1 font-mono text-sm font-black text-ink">
                    <Heart className="h-3.5 w-3.5 fill-coral text-coral" />
                    {likeCount}
                  </span>
                  <span className="text-[10px] text-muted">{likeLabel}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
import { CreatorMark } from '../components/CreatorMark';
