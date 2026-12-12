import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Images, RefreshCw, Rss, Trophy, UserPlus } from 'lucide-react';
import type { FollowListResponse, GalleryImage, GalleryListResponse } from '@spaceport/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useGalleryInteractions } from '../lib/useGalleryInteractions';
import Button, { buttonClass } from '../components/Button';
import EmptyState from '../components/EmptyState';
import GalleryCard from '../components/GalleryCard';
import GalleryDetailModal from '../components/GalleryDetailModal';
import MasonryGrid from '../components/MasonryGrid';
import Pagination from '../components/Pagination';
import SectionHeading from '../components/SectionHeading';

const PAGE_SIZE = 35;
const SKELETON_HEIGHTS = [240, 320, 280, 360, 260, 300, 340, 240];

// 关注动态：关注创作者的已发布作品流（createdAt desc），登录可见
export default function FeedPage() {
  const { user, loading: authLoading } = useAuth();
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

  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);

  const [images, setImages] = useState<GalleryImage[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<GalleryImage | null>(null);
  // 空态区分：null=未知/检查中，0=未关注任何人，>0=关注的人暂无作品
  const [followingTotal, setFollowingTotal] = useState<number | null>(null);
  const requestSeqRef = useRef(0);
  const listTopRef = useRef<HTMLDivElement | null>(null);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (!userId) return undefined;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setFailed(false);
    api
      .get<GalleryListResponse>('/api/gallery/feed', { page, pageSize: PAGE_SIZE })
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        setImages(res.items);
        setTotal(res.total);
        reset();
      })
      .catch(() => {
        if (seq !== requestSeqRef.current) return;
        setFailed(true);
        setImages([]);
        setTotal(0);
      })
      .finally(() => {
        if (seq === requestSeqRef.current) setLoading(false);
      });
    // 请求序号在下次请求时递增即可作废旧结果
    return undefined;
  }, [userId, page, reloadKey, reset]);

  // feed 为空时回读关注数，区分「未关注任何人」与「关注的人暂无作品」
  useEffect(() => {
    if (!userId || loading || failed || total > 0) return undefined;
    let alive = true;
    api
      .get<FollowListResponse>('/api/users/me/following', { page: 1, pageSize: 1 })
      .then((res) => {
        if (alive) setFollowingTotal(res.total);
      })
      .catch(() => {
        if (alive) setFollowingTotal(null);
      });
    return () => {
      alive = false;
    };
  }, [userId, loading, failed, total, reloadKey]);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const next = new URLSearchParams(params);
      if (nextPage > 1) next.set('page', String(nextPage));
      else next.delete('page');
      setParams(next);
      listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [params, setParams],
  );

  const displayedImages = images.map((image) => ({
    ...image,
    ...resolveLike(image),
    commentCount: commentCounts[image.id] ?? image.commentCount,
    favorited: resolveFavorited(image),
  }));
  const selectedView = selected
    ? {
        ...selected,
        ...resolveLike(selected),
        commentCount: commentCounts[selected.id] ?? selected.commentCount,
        favorited: resolveFavorited(selected),
      }
    : null;

  if (authLoading) {
    return <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6"><div className="h-64 animate-pulse border border-space-200 bg-space-100" /></div>;
  }

  if (!user) {
    return <Navigate to={`/login?next=${encodeURIComponent('/feed')}`} replace />;
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <SectionHeading
        eyebrow="Following Feed"
        title="关注动态"
        description="你关注的创作者最新发布的作品，按发布时间倒序排列。"
        action={
          <Link to="/gallery" className={buttonClass({ variant: 'ghost', size: 'sm' })}>
            去画廊发现更多
          </Link>
        }
      />

      <div ref={listTopRef} className="mb-6 mt-6 flex flex-wrap items-center justify-between gap-3 scroll-mt-16">
        {total > PAGE_SIZE ? (
          <Pagination flush navFirst page={page} total={total} pageSize={PAGE_SIZE} onChange={handlePageChange} label="件作品" />
        ) : (
          <p className="text-xs text-muted">
            共 <span className="font-mono font-bold text-ink">{total}</span> 件作品
          </p>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => setReloadKey((key) => key + 1)}
        >
          刷新
        </Button>
      </div>

      {loading ? (
        <MasonryGrid
          items={SKELETON_HEIGHTS}
          getId={(_height, index) => `skeleton-${index}`}
          getAspectRatio={() => null}
          renderItem={(_height, index) => (
            <div aria-hidden="true">
              <div className="animate-pulse border border-space-200 bg-space-100" style={{ height: SKELETON_HEIGHTS[index] }} />
              <div className="border border-t-0 border-space-200 bg-white px-2.5 py-2">
                <div className="h-3 w-2/3 animate-pulse bg-space-100" />
                <div className="mt-1.5 h-3 w-1/3 animate-pulse bg-space-100" />
              </div>
            </div>
          )}
        />
      ) : failed ? (
        <EmptyState
          icon={RefreshCw}
          title="动态加载失败"
          description="网络似乎出了点问题，稍后再试试吧"
          action={
            <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              重试
            </Button>
          }
        />
      ) : images.length === 0 ? (
        followingTotal === 0 ? (
          <EmptyState
            icon={UserPlus}
            title="还没有关注任何创作者"
            description="去画廊或二创榜单发现喜欢的创作者，关注后他们的新作品会第一时间出现在这里。"
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link to="/gallery" className={buttonClass({ variant: 'primary', size: 'sm' })}>
                  去画廊找创作者
                </Link>
                <Link to="/rankings" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                  <Trophy className="h-3.5 w-3.5" /> 看看二创榜单
                </Link>
              </div>
            }
          />
        ) : followingTotal != null && followingTotal > 0 ? (
          <EmptyState
            icon={Rss}
            title="关注的创作者还没有发布作品"
            description="他们发布新作品后会出现在这里；也可以去画廊发现更多创作者。"
            action={
              <Link to="/gallery" className={buttonClass({ variant: 'primary', size: 'sm' })}>
                去画廊逛逛
              </Link>
            }
          />
        ) : (
          <EmptyState
            icon={Images}
            title="暂无关注动态"
            description="稍后再来看看，或去画廊发现更多创作者。"
            action={
              <Link to="/gallery" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                去画廊逛逛
              </Link>
            }
          />
        )
      ) : (
        <>
          <MasonryGrid
            items={displayedImages}
            getId={(image) => image.id}
            getAspectRatio={(image) =>
              image.imageWidth && image.imageHeight ? image.imageWidth / image.imageHeight : null
            }
            renderItem={(image) => (
              <GalleryCard
                image={image}
                likePending={Boolean(likePendingIds[image.id])}
                onOpen={setSelected}
                onToggleLike={(target) => void toggleLike(target)}
              />
            )}
          />
          <div className="mt-4 flex">
            <Pagination flush navFirst page={page} total={total} pageSize={PAGE_SIZE} onChange={handlePageChange} label="件作品" />
          </div>
        </>
      )}

      <GalleryDetailModal
        image={selectedView}
        likePending={selected ? Boolean(likePendingIds[selected.id]) : false}
        onClose={() => setSelected(null)}
        onToggleLike={(target) => void toggleLike(target)}
        onCommentCountChange={handleCommentCountChange}
        favorited={Boolean(selectedView?.favorited)}
        favoritePending={selected ? Boolean(favoritePendingIds[selected.id]) : false}
        onToggleFavorite={(target) => void toggleFavorite(target)}
      />
    </div>
  );
}
