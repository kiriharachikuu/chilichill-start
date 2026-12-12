import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  Globe2,
  Heart,
  Images,
  RefreshCw,
  Search,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import type {
  GalleryImage,
  SearchActivityItem,
  SearchDomain,
  SearchGalleryItem,
  SearchGroupItem,
  SearchResponse,
  SearchSiteItem,
} from '@spaceport/shared';
import { REGION_NAME } from '@spaceport/shared';
import { api } from '../lib/api';
import { gradientFor, initialOf } from '../lib/format';
import { externalRedirectHref } from '../lib/redirect';
import { useGalleryInteractions } from '../lib/useGalleryInteractions';
import ActivityCard from '../components/ActivityCard';
import Button, { buttonClass } from '../components/Button';
import Card from '../components/Card';
import EmptyState from '../components/EmptyState';
import GalleryDetailModal from '../components/GalleryDetailModal';
import SearchInput from '../components/SearchInput';
import SectionHeading from '../components/SectionHeading';
import { useToast } from '../components/Toast';

// 每域最多展示 6 条（后端 limit 上限 10），更多结果走各列表页
const SEARCH_LIMIT = 6;
const MAX_QUERY_LENGTH = 50;

interface DomainMeta {
  key: SearchDomain;
  title: string;
  icon: LucideIcon;
  // 「查看全部」跳转：群/站/画廊列表页支持 q；活动列表后端暂不支持 q，只跳列表页
  moreHref: (q: string) => string;
}

const DOMAIN_METAS: DomainMeta[] = [
  { key: 'groups', title: '群舱', icon: UsersRound, moreHref: (q) => `/groups?q=${encodeURIComponent(q)}` },
  { key: 'sites', title: '站点', icon: Globe2, moreHref: (q) => `/sites?q=${encodeURIComponent(q)}` },
  { key: 'gallery', title: '画廊', icon: Images, moreHref: (q) => `/gallery?q=${encodeURIComponent(q)}` },
  { key: 'activities', title: '活动', icon: CalendarDays, moreHref: () => '/activities' },
];

// ===== 轻量结果卡片 =====
// 搜索接口只返回白名单轻量字段，不足以驱动完整 GroupCard/SiteCard，
// 这里做视觉一致的轻量变体：群卡片进站内详情，站点卡片走安全外链跳转。

function SearchGroupCard({ item }: { item: SearchGroupItem }) {
  return (
    <Card className="flex items-center gap-3">
      <div
        className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/12 text-lg font-semibold text-ink"
        style={{ backgroundImage: gradientFor(item.name) }}
      >
        {item.coverUrl ? (
          <img src={item.coverUrl} alt={`${item.name} 封面`} className="h-full w-full object-cover" />
        ) : (
          initialOf(item.name)
        )}
      </div>
      <div className="min-w-0 flex-1">
        <Link
          to={`/groups/${item.id}`}
          className="block truncate text-base font-semibold text-ink transition hover:text-amber"
        >
          {item.name}
        </Link>
        <p className="mt-1 truncate font-mono text-xs text-muted">
          {item.groupNumber ? `群号 ${item.groupNumber}` : '群号待补充'}
          {item.regionCode ? ` · ${REGION_NAME[item.regionCode] ?? item.regionCode}` : ''}
        </p>
      </div>
    </Card>
  );
}

function SearchSiteCard({ item }: { item: SearchSiteItem }) {
  return (
    <Card padded={false} className="overflow-hidden">
      <Link to={externalRedirectHref(item.url)} className="group block">
        <div className="relative h-28 overflow-hidden border-b border-white/8">
          {item.coverUrl ? (
            <img
              src={item.coverUrl}
              alt={`${item.title} 封面`}
              loading="lazy"
              className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.04]"
            />
          ) : (
            <div
              className="flex h-full w-full items-center justify-center"
              style={{ backgroundImage: gradientFor(item.title) }}
            >
              <span className="text-3xl font-semibold text-ink/85">{initialOf(item.title)}</span>
            </div>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 p-4">
          <span className="truncate text-sm font-semibold text-ink transition group-hover:text-mint">
            {item.title}
          </span>
          <ArrowUpRight className="h-4 w-4 shrink-0 text-muted transition group-hover:text-mint" />
        </div>
      </Link>
    </Card>
  );
}

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const toast = useToast();
  const { likePendingIds, resolveLike, toggleLike, handleCommentCountChange, commentCounts } =
    useGalleryInteractions();

  const [keyword, setKeyword] = useState(q);
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // 画廊结果点击后拉取完整作品数据，复用画廊详情弹窗（与画廊页行为一致）
  const [selected, setSelected] = useState<GalleryImage | null>(null);

  // URL q 变化（回退/前进/再次搜索）时同步输入框
  useEffect(() => {
    setKeyword(q);
  }, [q]);

  useEffect(() => {
    if (!q) {
      setData(null);
      setFailed(false);
      setLoading(false);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    setFailed(false);
    api
      .get<SearchResponse>('/api/search', { q, limit: SEARCH_LIMIT })
      .then((res) => {
        if (alive) setData(res);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        setData(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [q, reloadKey]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const next = keyword.trim();
    if (next.length > MAX_QUERY_LENGTH) {
      toast.error(`关键词最长 ${MAX_QUERY_LENGTH} 个字符`);
      return;
    }
    const nextParams = new URLSearchParams(params);
    if (next) nextParams.set('q', next);
    else nextParams.delete('q');
    setParams(nextParams);
  };

  // 搜索 items 是轻量字段：先取完整作品（含 liked/评论数/上传者）再开弹窗
  const openGallery = useCallback(
    async (id: string) => {
      try {
        const res = await api.get<{ item: GalleryImage }>(`/api/gallery/${id}`);
        setSelected(res.item);
      } catch {
        toast.error('作品加载失败，请稍后再试');
      }
    },
    [toast],
  );

  const selectedView = selected
    ? {
        ...selected,
        ...resolveLike(selected),
        commentCount: commentCounts[selected.id] ?? selected.commentCount,
      }
    : null;

  const allEmpty =
    data !== null && DOMAIN_METAS.every((meta) => data.domains[meta.key].total === 0);

  const renderDomainItems = (meta: DomainMeta) => {
    if (!data) return null;
    const domain = data.domains[meta.key];
    switch (meta.key) {
      case 'groups':
        return (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {(domain.items as SearchGroupItem[]).map((item) => (
              <SearchGroupCard key={item.id} item={item} />
            ))}
          </div>
        );
      case 'sites':
        return (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {(domain.items as SearchSiteItem[]).map((item) => (
              <SearchSiteCard key={item.id} item={item} />
            ))}
          </div>
        );
      case 'gallery':
        return (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {(domain.items as SearchGalleryItem[]).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void openGallery(item.id)}
                aria-label={item.title ? `查看作品「${item.title}」` : '查看作品详情'}
                className="group border border-space-200 bg-white text-left transition-colors hover:border-amber"
              >
                <span className="block aspect-square overflow-hidden bg-space-100">
                  <img
                    src={item.imageUrl}
                    alt={item.title || '画廊作品'}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                  />
                </span>
                <span className="block px-2 py-1.5">
                  <span className="block truncate text-xs font-extrabold text-ink">
                    {item.title || '未命名作品'}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1 text-[10px] text-muted">
                    <Heart className="h-3 w-3" />
                    {item.likeCount}
                  </span>
                </span>
              </button>
            ))}
          </div>
        );
      case 'activities':
        return (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {(domain.items as SearchActivityItem[]).map((item) => (
              // 搜索 items 不含起止时间等字段：按历届存档补齐（无状态徽标与日期行）
              <ActivityCard
                key={item.id}
                activity={{
                  ...item,
                  startDate: null,
                  endDate: null,
                  published: true,
                  sortOrder: 0,
                  createdAt: '',
                  updatedAt: '',
                }}
              />
            ))}
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-8 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
      <SectionHeading
        eyebrow="Search"
        title="全站搜索"
        description={q ? `「${q}」的搜索结果，按内容类型分组展示` : '一次搜遍群舱、站点、画廊作品与活动档案'}
      />

      <form onSubmit={handleSubmit} role="search" className="flex flex-wrap items-center gap-3">
        <div className="w-full sm:w-96">
          <SearchInput value={keyword} onChange={setKeyword} placeholder="输入关键词，回车搜索…" />
        </div>
        <Button type="submit" size="md" icon={<Search className="h-4 w-4" />}>
          搜索
        </Button>
      </form>

      {!q ? (
        <EmptyState
          icon={Search}
          title="输入关键词开始搜索"
          description="支持群名、站点标题、作品标题与活动名称，最长 50 个字符"
        />
      ) : loading ? (
        <div className="space-y-6">
          {Array.from({ length: 2 }).map((_, section) => (
            <div key={section} className="space-y-4">
              <div className="h-6 w-40 animate-pulse rounded-lg bg-white/[0.06]" />
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 3 }).map((_, index) => (
                  <div key={index} className="h-28 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : failed ? (
        <EmptyState
          icon={RefreshCw}
          title="搜索信号暂时中断"
          description="没能读取搜索结果，请确认网络后重试。"
          action={
            <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              <RefreshCw className="h-4 w-4" /> 重新搜索
            </Button>
          }
        />
      ) : allEmpty ? (
        <EmptyState
          icon={Search}
          title={`没有找到与「${q}」相关的内容`}
          description="换个关键词试试；如果你手上有相关作品或资料，也欢迎投稿，让这条轨道热闹起来。"
          action={
            <Link to="/submit" className={buttonClass({ variant: 'primary', size: 'sm' })}>
              去投稿
            </Link>
          }
        />
      ) : (
        <div className="space-y-10">
          {DOMAIN_METAS.map((meta) => {
            const domain = data?.domains[meta.key];
            if (!domain || domain.total === 0) return null;
            const Icon = meta.icon;
            return (
              <section key={meta.key} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="flex items-center gap-2 text-lg font-semibold text-ink">
                    <Icon className="h-4 w-4 text-amber" />
                    {meta.title}
                    <span className="text-xs font-normal text-muted">共 {domain.total} 条命中</span>
                  </h3>
                  <Link to={meta.moreHref(q)} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
                    查看全部 <ChevronRight className="h-4 w-4" />
                  </Link>
                </div>
                {renderDomainItems(meta)}
              </section>
            );
          })}
        </div>
      )}

      <GalleryDetailModal
        image={selectedView}
        likePending={selected ? Boolean(likePendingIds[selected.id]) : false}
        onClose={() => setSelected(null)}
        onToggleLike={(target) => void toggleLike(target)}
        onCommentCountChange={handleCommentCountChange}
      />
    </div>
  );
}