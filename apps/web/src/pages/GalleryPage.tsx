import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUp, Images, RefreshCw } from 'lucide-react';
import {
  GALLERY_MEDIA_TYPES,
  GALLERY_MEDIA_TYPE_LABELS,
  type GalleryImage,
  type GalleryListResponse,
  type GalleryMediaType,
  type GallerySort,
} from '@spaceport/shared';
import { api } from '../lib/api';
import { useDebouncedValue } from '../lib/hooks';
import EmptyState from '../components/EmptyState';
import GalleryCard from '../components/GalleryCard';
import GalleryDetailModal from '../components/GalleryDetailModal';
import MasonryGrid from '../components/MasonryGrid';
import Pagination from '../components/Pagination';
import Button, { buttonClass } from '../components/Button';
import SearchInput from '../components/SearchInput';
import SectionHeading from '../components/SectionHeading';
import TagChip from '../components/TagChip';
import { useGalleryInteractions } from '../lib/useGalleryInteractions';
import { useToast } from '../components/Toast';

const PAGE_SIZE = 35;
const SKELETON_HEIGHTS = [240, 320, 280, 360, 260, 300, 340, 240, 280, 320, 260, 300];
// 标签 chips 展示的高频标签数量上限
const TAG_CHIP_LIMIT = 10;
// 画廊自由标签没有配色信息，按名称哈希取固定色，保证同名标签颜色稳定
const TAG_CHIP_COLORS = ['#FFB454', '#7C9EFF', '#5EEAD4', '#F87171', '#C084FC', '#FACC15'];

function tagChipColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return TAG_CHIP_COLORS[hash % TAG_CHIP_COLORS.length];
}

export default function GalleryPage() {
  const {
    likePendingIds,
    resolveLike,
    toggleLike,
    handleCommentCountChange,
    commentCounts,
    favoritePendingIds,
    resolveFavorited,
    toggleFavorite,
    reset,
  } = useGalleryInteractions();
  const toast = useToast();

  // ===== 筛选状态全部以 URL query 为准（可分享、可回退、刷新保持）=====
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const tag = params.get('tag') ?? '';
  const mediaTypeParam = params.get('mediaType') ?? '';
  const mediaType = (GALLERY_MEDIA_TYPES as readonly string[]).includes(mediaTypeParam)
    ? (mediaTypeParam as GalleryMediaType)
    : '';
  const sort: GallerySort = params.get('sort') === 'hot' ? 'hot' : 'latest';
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);
  // 通知跳转定位参数：/gallery?focus=<imageId> 直达对应作品详情弹窗
  const focus = params.get('focus') ?? '';
  const hasFilter = Boolean(q || tag || mediaType) || sort === 'hot';

  const [search, setSearch] = useState(q);
  const debouncedSearch = useDebouncedValue(search, 300);

  const [images, setImages] = useState<GalleryImage[]>([]);
  const [total, setTotal] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<GalleryImage | null>(null);
  const [showTop, setShowTop] = useState(false);
  // 已加载作品的标签词频（跨页/跨筛选累计），仅作高频 chips 排序参考
  const [tagCounts, setTagCounts] = useState<Record<string, number>>({});

  // 请求序号：筛选快速切换时只采纳最新一次请求的结果
  const requestSeqRef = useRef(0);
  const listTopRef = useRef<HTMLDivElement | null>(null);

  const update = (patch: Record<string, string | undefined>, options?: { replace?: boolean }) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === '') next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace: options?.replace ?? false });
  };

  // 关键词防抖 300ms 后写入 URL（replace 避免每次输入都产生历史记录）
  const lastPushedRef = useRef(q);
  useEffect(() => {
    if (debouncedSearch !== q) {
      lastPushedRef.current = debouncedSearch;
      update({ q: debouncedSearch || undefined, page: undefined }, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  // 浏览器回退/前进等外部 URL 变化时，把输入框同步回 URL 值
  useEffect(() => {
    if (q !== lastPushedRef.current) {
      setSearch(q);
    }
  }, [q]);

  const fetchPage = useCallback(
    async (nextPage: number) => {
      const seq = ++requestSeqRef.current;
      setInitialLoading(true);
      setFailed(false);
      try {
        const res = await api.get<GalleryListResponse>('/api/gallery', {
          q: q || undefined,
          tag: tag || undefined,
          mediaType: mediaType || undefined,
          sort: sort === 'hot' ? 'hot' : undefined,
          page: nextPage,
          pageSize: PAGE_SIZE,
        });
        if (seq !== requestSeqRef.current) return;
        setImages(res.items);
        setTotal(res.total);
        reset();
        // 聚合已加载作品的标签词频，驱动筛选栏的高频标签 chips（零新接口）
        setTagCounts((prev) => {
          const next = { ...prev };
          for (const image of res.items) {
            for (const name of image.tags) {
              next[name] = (next[name] ?? 0) + 1;
            }
          }
          return next;
        });
      } catch {
        if (seq !== requestSeqRef.current) return;
        setFailed(true);
        // 已有数据时错误门不渲染，用 toast 保证刷新失败有可见反馈
        toast.error('画廊加载失败，请稍后再试');
      } finally {
        if (seq === requestSeqRef.current) {
          setInitialLoading(false);
        }
      }
    },
    [q, tag, mediaType, sort, reset, toast],
  );

  // URL 筛选/页码变化即重新请求
  useEffect(() => {
    void fetchPage(page);
  }, [fetchPage, page, reloadKey]);

  // ===== focus 定位：挂载/参数变化时拉取作品并打开详情弹窗（与 SearchPage 的 Modal 方案一致）=====
  // 记录已请求的 focus id，避免 StrictMode / 无关重渲染触发重复拉取
  const focusRequestedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focus) {
      focusRequestedRef.current = null;
      return undefined;
    }
    if (focusRequestedRef.current === focus) return undefined;
    focusRequestedRef.current = focus;
    let alive = true;
    api
      .get<{ item: GalleryImage }>(`/api/gallery/${focus}`)
      .then((res) => {
        if (alive) setSelected(res.item);
      })
      .catch(() => {
        if (!alive) return;
        // 作品不存在/已下架：提示并清掉定位参数（replace 不产生历史记录）
        toast.error('作品不存在或已下架');
        update({ focus: undefined }, { replace: true });
      });
    return () => {
      alive = false;
    };
    // update 依赖 params，入依赖会在筛选变化时误触发；仅 focus 变化时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // 关闭详情弹窗时同步清掉 focus 参数，保证 URL 与弹窗状态一致
  const closeDetail = () => {
    setSelected(null);
    if (params.get('focus')) update({ focus: undefined }, { replace: true });
  };

  // 翻页写入 URL 并回到列表顶部
  const handlePageChange = useCallback(
    (nextPage: number) => {
      update({ page: nextPage > 1 ? String(nextPage) : undefined });
      listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [params],
  );

  const clearFilters = () => {
    setSearch('');
    setParams(new URLSearchParams(), { replace: true });
  };

  // 高频前 N 个标签；选中标签始终保留，保证可点击取消
  const tagChips = useMemo(() => {
    const entries = Object.entries(tagCounts).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    const top = entries.slice(0, TAG_CHIP_LIMIT).map(([name, count]) => ({ name, count }));
    if (tag && !top.some((item) => item.name === tag)) {
      top.unshift({ name: tag, count: tagCounts[tag] ?? 0 });
    }
    return top;
  }, [tagCounts, tag]);

  // 滚过约一屏后显示右下角返回顶部按钮；
  // footer 顶边进入按钮区域时自动抬升到 footer 上方，避免遮挡 footer 文字
  const topBtnRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const updatePosition = () => {
      setShowTop(window.scrollY > 480);
      const btn = topBtnRef.current;
      if (!btn) return;
      const footer = document.querySelector('footer');
      const footerTop = footer?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
      // 按钮底边默认距视口 24px；与 footer 重叠时抬到 footer 上方 8px
      btn.style.bottom = `${Math.max(24, window.innerHeight - footerTop + 8)}px`;
    };
    updatePosition();
    window.addEventListener('scroll', updatePosition, { passive: true });
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
    };
  }, []);

  // 图片实际加载后上报真实尺寸，修正瀑布流占位高度
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  const handleMeasure = useCallback((id: string, width: number, height: number) => {
    setMeasured((prev) => {
      const current = prev[id];
      if (current && current.width === width && current.height === height) {
        return prev;
      }
      return { ...prev, [id]: { width, height } };
    });
  }, []);

  const getAspectRatio = useCallback(
    (image: GalleryImage): number | null => {
      const actual = measured[image.id];
      if (actual) {
        return actual.width / actual.height;
      }
      if (image.imageWidth && image.imageHeight) {
        return image.imageWidth / image.imageHeight;
      }
      return null;
    },
    [measured],
  );

  // 评论数以本地覆盖态优先，发/删评论后卡片与弹窗即时更新
  const selectedView = selected
    ? {
        ...selected,
        ...resolveLike(selected),
        commentCount: commentCounts[selected.id] ?? selected.commentCount,
        favorited: resolveFavorited?.(selected) ?? selected.favorited,
      }
    : null;
  const displayedImages = images.map((image) => ({
    ...image,
    ...resolveLike(image),
    commentCount: commentCounts[image.id] ?? image.commentCount,
    favorited: resolveFavorited?.(image) ?? image.favorited,
  }));

  // 筛选 pill 按钮的统一样式（与画廊浅色卡片风格一致）
  const pillClass = (active: boolean) =>
    `rounded-full border px-3 py-1 text-xs font-bold transition-colors ${
      active
        ? 'border-amber bg-amber-50 text-amber-600'
        : 'border-space-200 bg-white text-muted hover:border-amber hover:text-ink'
    }`;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <SectionHeading
        eyebrow="Gallery"
        title="粉丝画廊"
        description="这里收藏着粉丝们为 ChiliChill 创作的绘画与设计，欢迎喜欢与评论"
      />

      {/* 筛选栏：关键词 / 类型 / 排序 / 标签，全部状态写入 URL query */}
      <div className="mt-6 space-y-3 border border-space-200 bg-white px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-full sm:w-72">
            <SearchInput value={search} onChange={setSearch} placeholder="搜索作品标题或简介…" />
          </div>
          <div className="flex items-center gap-1.5" role="group" aria-label="作品类型">
            <button type="button" onClick={() => update({ mediaType: undefined, page: undefined })} className={pillClass(!mediaType)}>
              全部
            </button>
            {GALLERY_MEDIA_TYPES.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() =>
                  update({ mediaType: mediaType === key ? undefined : key, page: undefined })
                }
                className={pillClass(mediaType === key)}
              >
                {GALLERY_MEDIA_TYPE_LABELS[key]}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 sm:ml-auto" role="group" aria-label="排序方式">
            <button
              type="button"
              onClick={() => update({ sort: undefined, page: undefined })}
              className={pillClass(sort === 'latest')}
            >
              最新
            </button>
            <button
              type="button"
              onClick={() => update({ sort: 'hot', page: undefined })}
              className={pillClass(sort === 'hot')}
            >
              最热
            </button>
          </div>
        </div>

        {tagChips.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs text-muted">标签</span>
            {tagChips.map((item) => (
              <TagChip
                key={item.name}
                tag={{ name: item.name, color: tagChipColor(item.name) }}
                count={item.count}
                selected={tag === item.name}
                onClick={() =>
                  update({ tag: tag === item.name ? undefined : item.name, page: undefined })
                }
              />
            ))}
          </div>
        ) : null}

        {hasFilter ? (
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex items-center gap-1 rounded-lg border border-space-200 px-2.5 py-1 text-xs text-muted transition-colors hover:border-amber hover:text-amber"
          >
            <RefreshCw className="h-3.5 w-3.5" /> 清除筛选
          </button>
        ) : null}
      </div>

      <div
        ref={listTopRef}
        className="mb-6 mt-6 flex flex-wrap items-center justify-between gap-3 scroll-mt-16"
      >
        {total > PAGE_SIZE ? (
          <Pagination
            flush
            navFirst
            page={page}
            total={total}
            pageSize={PAGE_SIZE}
            onChange={handlePageChange}
            label="件作品"
          />
        ) : (
          <p className="text-xs text-muted">
            共 <span className="font-mono font-bold text-ink">{total}</span> 件作品
          </p>
        )}
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => setReloadKey((key) => key + 1)}
          >
            刷新
          </Button>
        </div>
      </div>

      {initialLoading ? (
        <MasonryGrid
          items={SKELETON_HEIGHTS}
          getId={(_height, index) => `skeleton-${index}`}
          getAspectRatio={() => null}
          renderItem={(_height, index) => (
            <div aria-hidden="true">
              <div
                className="animate-pulse border border-space-200 bg-space-100"
                style={{ height: SKELETON_HEIGHTS[index] }}
              />
              <div className="border border-t-0 border-space-200 bg-white px-2.5 py-2">
                <div className="h-3 w-2/3 animate-pulse bg-space-100" />
                <div className="mt-1.5 h-3 w-1/3 animate-pulse bg-space-100" />
              </div>
            </div>
          )}
        />
      ) : failed && images.length === 0 ? (
        <EmptyState
          icon={Images}
          title="画廊加载失败"
          description="网络似乎出了点问题，稍后再试试吧"
          action={
            <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              重试
            </Button>
          }
        />
      ) : images.length === 0 ? (
        hasFilter ? (
          <EmptyState
            icon={Images}
            title="没有找到符合条件的作品"
            description="换个关键词、类型或标签试试，也欢迎投稿你的作品。"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="secondary" size="sm" onClick={clearFilters}>
                  清除筛选
                </Button>
                <Link to="/submit" className={buttonClass({ variant: 'primary', size: 'sm' })}>
                  去投稿
                </Link>
              </div>
            }
          />
        ) : (
          <EmptyState
            icon={Images}
            title="画廊还没有作品"
            description="运营团队正在筹备第一批展品，敬请期待"
          />
        )
      ) : (
        <>
          <MasonryGrid
            items={displayedImages}
            getId={(image) => image.id}
            getAspectRatio={getAspectRatio}
            renderItem={(image) => (
              <GalleryCard
                image={image}
                likePending={Boolean(likePendingIds[image.id])}
                onOpen={setSelected}
                onToggleLike={(target) => void toggleLike(target)}
                onMeasure={handleMeasure}
              />
            )}
          />
          <div className="mt-4 flex">
            <Pagination
              flush
              navFirst
              page={page}
              total={total}
              pageSize={PAGE_SIZE}
              onChange={handlePageChange}
              label="件作品"
            />
          </div>
        </>
      )}

      <GalleryDetailModal
        image={selectedView}
        likePending={selected ? Boolean(likePendingIds[selected.id]) : false}
        onClose={closeDetail}
        onToggleLike={(target) => void toggleLike(target)}
        onCommentCountChange={handleCommentCountChange}
        favorited={Boolean(selectedView?.favorited)}
        favoritePending={selected ? Boolean(favoritePendingIds?.[selected.id]) : false}
        onToggleFavorite={toggleFavorite ? (target) => void toggleFavorite(target) : undefined}
      />

      <button
        type="button"
        ref={topBtnRef}
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        aria-label="返回顶部"
        className={`fixed right-6 z-30 flex h-11 w-11 items-center justify-center rounded-lg border border-space-200 bg-white text-ink shadow-lg shadow-space-950/10 transition hover:border-amber hover:text-amber ${
          showTop ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0'
        }`}
      >
        <ArrowUp className="h-5 w-5" />
      </button>
    </div>
  );
}