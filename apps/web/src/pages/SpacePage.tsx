import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Award, CalendarDays, Globe2, Images, MapPin, Search, Sparkles, UserCheck, UserPlus, UsersRound, type LucideIcon } from 'lucide-react';
import {
  type BadgeWallItem,
  type BadgeWallResponse,
  type FollowToggleResponse,
  type GalleryImage,
  type Group,
  type Site,
  type SpaceResourceItem,
  type SpaceResponse,
  type SpaceResourcesResponse,
} from '@spaceport/shared';
import { CreatorMark } from '../components/CreatorMark';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, gradientFor, initialOf } from '../lib/format';
import { useGalleryInteractions } from '../lib/useGalleryInteractions';
import { useLoginDialog } from '../components/LoginModal';
import { useToast } from '../components/Toast';
import BadgeWall from '../components/BadgeWall';
import Button from '../components/Button';
import Card from '../components/Card';
import EmptyState from '../components/EmptyState';
import GalleryCard from '../components/GalleryCard';
import GalleryDetailModal from '../components/GalleryDetailModal';
import GroupCard from '../components/GroupCard';
import MasonryGrid from '../components/MasonryGrid';
import Pagination from '../components/Pagination';
import SiteCard from '../components/SiteCard';

const PAGE_SIZE = 12;

// 合法页签键值：与通知 linkUrl 的 /space/<uid>?tab=badges 口径一致
const TAB_KEYS = ['groups', 'sites', 'gallery', 'badges'];

// 空间公开资料：后端已在 SpaceResponse 基础上附带粉丝/关注计数与当前登录者的关注态
interface SpaceProfileResponse extends SpaceResponse {
  followerCount?: number;
  followingCount?: number;
  isFollowed?: boolean;
}

export default function SpacePage() {
  const { uid } = useParams<{ uid: string }>();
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
  const { user: viewer } = useAuth();
  const { openLogin } = useLoginDialog();
  const [followBusy, setFollowBusy] = useState(false);
  // 页签初始化自 ?tab=，非法值回退默认（首个有内容的页签）
  const [params, setParams] = useSearchParams();
  const urlTab = params.get('tab');
  const initialTab = urlTab && TAB_KEYS.includes(urlTab) ? urlTab : null;
  // uid 切换时在 effect 内读取最新 URL 页签；用 ref 避免把 params 放进依赖引发重复请求
  const urlTabRef = useRef(initialTab);
  urlTabRef.current = initialTab;
  const [data, setData] = useState<SpaceProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<string | null>(initialTab);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<SpaceResourceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [selected, setSelected] = useState<GalleryImage | null>(null);
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  const [badgeItems, setBadgeItems] = useState<BadgeWallItem[]>([]);
  const [badgesLoading, setBadgesLoading] = useState(false);
  const [badgesLoaded, setBadgesLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    setData(null);
    setTab(urlTabRef.current);
    setPage(1);
    setItems([]);
    setTotal(0);
    setSelected(null);
    setBadgeItems([]);
    setBadgesLoading(false);
    setBadgesLoaded(false);
    reset();
    api
      .get<SpaceProfileResponse>(`/api/users/uid/${uid ?? ''}`)
      .then((result) => {
        if (alive) setData(result);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // 登录态变化（如经登录引导完成登录）后回读 isFollowed / 计数
  }, [uid, reset, viewer?.uid]);

  // 内容类型分页签：资源类只显示有内容的类型；勋章页签常驻（空时展示「还没有勋章」空态）
  const counts = data?.counts ?? { groups: 0, sites: 0, gallery: 0 };
  const tabs: { key: string; label: string; icon: LucideIcon; count?: number }[] = [
    { key: 'groups', label: '粉丝群', icon: UsersRound, count: counts.groups },
    { key: 'sites', label: '网站', icon: Globe2, count: counts.sites },
    { key: 'gallery', label: '画廊', icon: Images, count: counts.gallery },
    { key: 'badges', label: '勋章', icon: Award, count: badgesLoaded ? badgeItems.length : undefined },
  ].filter((item) => item.key === 'badges' || (item.count ?? 0) > 0);
  const activeTab = tab && tabs.some((item) => item.key === tab) ? tab : tabs[0]?.key ?? null;

  // Tab 内分页加载资源（勋章页签走独立加载逻辑）
  useEffect(() => {
    if (!data || !activeTab || activeTab === 'badges') return;
    let alive = true;
    setItemsLoading(true);
    const type = activeTab === 'groups' ? 'GROUP' : activeTab === 'sites' ? 'SITE' : 'GALLERY';
    api
      .get<SpaceResourcesResponse>(
        `/api/users/uid/${uid ?? ''}/resources?type=${type}&page=${page}&pageSize=${PAGE_SIZE}`,
      )
      .then((result) => {
        if (!alive) return;
        setItems(result.items);
        setTotal(result.total);
      })
      .catch(() => {
        if (!alive) return;
        setItems([]);
        setTotal(0);
        toast.error('内容加载失败，请稍后再试');
      })
      .finally(() => {
        if (alive) setItemsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [data, activeTab, page, uid, toast]);

  // 勋章页签：首次进入时懒加载，每个 uid 只请求一次（仅已获得）
  useEffect(() => {
    if (!data || activeTab !== 'badges' || badgesLoaded) return;
    let alive = true;
    setBadgesLoading(true);
    api
      .get<BadgeWallResponse>(`/api/users/uid/${uid ?? ''}/badges`)
      .then((result) => {
        if (!alive) return;
        setBadgeItems(result.items);
        setBadgesLoaded(true);
      })
      .catch(() => {
        if (!alive) return;
        setBadgeItems([]);
        setBadgesLoaded(true);
        toast.error('勋章加载失败，请稍后再试');
      })
      .finally(() => {
        if (alive) setBadgesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [data, activeTab, badgesLoaded, uid, toast]);

  const handleTabChange = (key: string) => {
    if (key === tab) return;
    // 立即清空旧类型数据并进入加载态，避免一帧内用旧类型数据渲染新类型卡片
    setTab(key);
    setPage(1);
    setItems([]);
    setTotal(0);
    setItemsLoading(key !== 'badges');
    // 页签切换写 URL（replace 不产生历史记录），刷新/分享保持当前页签
    const next = new URLSearchParams(params);
    next.set('tab', key);
    setParams(next, { replace: true });
  };

  // 关注 / 取关：登录态 toggle 后以服务端结果回读；未登录点击走站内登录引导
  const handleToggleFollow = async () => {
    if (!data || followBusy) return;
    if (!viewer) {
      openLogin();
      return;
    }
    setFollowBusy(true);
    try {
      const result = await api.post<FollowToggleResponse>(`/api/users/${data.user.uid}/follow`);
      setData((prev) =>
        prev
          ? { ...prev, isFollowed: result.following, followerCount: result.followerCount }
          : prev,
      );
      toast.success(result.following ? `已关注 ${data.user.nickname}` : `已取消关注 ${data.user.nickname}`);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '操作失败，请稍后再试');
    } finally {
      setFollowBusy(false);
    }
  };

  // 图片实际加载后上报真实尺寸，修正瀑布流占位高度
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
  const displayedGalleryImages =
    activeTab === 'gallery'
      ? (items as GalleryImage[]).map((image) => ({
          ...image,
          ...resolveLike(image),
          commentCount: commentCounts[image.id] ?? image.commentCount,
          favorited: resolveFavorited?.(image) ?? image.favorited,
        }))
      : [];
  const selectedView = selected
    ? {
        ...selected,
        ...resolveLike(selected),
        commentCount: commentCounts[selected.id] ?? selected.commentCount,
        favorited: resolveFavorited?.(selected) ?? selected.favorited,
      }
    : null;

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="h-48 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="h-64 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
          ))}
        </div>
      </div>
    );
  }

  if (failed || !data) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
        <EmptyState
          title="没有找到这个空间"
          description="uid 可能不存在，或者用户已经离开星港。"
          icon={Search}
          action={
            <Link to="/groups" className="text-sm text-amber underline-offset-2 hover:underline">
              返回群舱导航
            </Link>
          }
        />
      </div>
    );
  }

  const { user } = data;
  const location = [user.province, user.city].filter(Boolean).join(' · ') || null;
  const isSelf = viewer != null && viewer.uid === user.uid;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-10 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
      <Card hover={false} className="overflow-hidden" padded={false}>
        <div
          className="relative h-36 w-full sm:h-48"
          style={user.bannerUrl ? undefined : { backgroundImage: gradientFor(user.nickname) }}
        >
          {user.bannerUrl ? (
            <img
              src={user.bannerUrl}
              alt="个人空间头图"
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgba(255,255,255,0.18),transparent_55%)]" />
          )}
          {/* 底部渐变过渡，让头图与信息区衔接更自然 */}
          <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-space-950/55 to-transparent" />
        </div>
        <div className="relative px-6 pb-6 sm:px-8">
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <div className="-mt-12 flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-3xl border border-space-200 bg-white text-3xl font-semibold text-ink shadow-lg shadow-space-950/40">
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt={`${user.nickname} 的头像`} className="h-full w-full object-cover" />
              ) : (
                initialOf(user.nickname)
              )}
            </div>
            <div className="min-w-0 flex-1 pb-1 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold text-ink">{user.nickname}</h1>
                <CreatorMark uid={user.uid} />
                <span className="rounded-full border border-amber/30 bg-amber/10 px-2.5 py-0.5 font-mono text-xs text-amber">
                  UID {user.uid}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                {location ? (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" /> {location}
                  </span>
                ) : null}
                <span className="inline-flex items-center gap-1">
                  <CalendarDays className="h-3.5 w-3.5" /> 加入于 {formatDateTime(user.createdAt)}
                </span>
              </div>
            </div>
          </div>
          {user.bio ? (
            <p className="mt-4 max-w-3xl text-sm leading-relaxed text-ink/80">{user.bio}</p>
          ) : null}
          {/* 轻社区：粉丝/关注计数纯展示；他人空间提供关注 toggle（未登录点击引导登录） */}
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
            <span className="text-xs text-muted">
              粉丝{' '}
              <span className="font-mono text-base font-bold text-ink">{data.followerCount ?? 0}</span>
            </span>
            <span className="text-xs text-muted">
              关注{' '}
              <span className="font-mono text-base font-bold text-ink">{data.followingCount ?? 0}</span>
            </span>
            {!isSelf ? (
              <Button
                size="sm"
                variant={data.isFollowed ? 'secondary' : 'primary'}
                loading={followBusy}
                icon={
                  data.isFollowed ? <UserCheck className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5" />
                }
                onClick={() => void handleToggleFollow()}
                aria-pressed={Boolean(data.isFollowed)}
              >
                {data.isFollowed ? '已关注' : '关注'}
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/8 bg-white/[0.03] p-1.5">
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => handleTabChange(item.key)}
              className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm transition ${
                active ? 'bg-amber/15 font-medium text-amber' : 'text-muted hover:bg-white/[0.04] hover:text-ink'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
              {item.count !== undefined ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[11px] ${
                    active ? 'bg-amber/20 text-amber' : 'bg-white/8 text-muted'
                  }`}
                >
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {activeTab === 'badges' ? (
        <BadgeWall items={badgeItems} showUnearned={false} loading={badgesLoading} emptyText="还没有勋章" />
      ) : itemsLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="h-64 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
          ))}
        </div>
      ) : activeTab === 'groups' ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(items as Group[]).map((group) => (
              <GroupCard key={group.id} group={group} />
            ))}
          </div>
          <Pagination page={page} total={total} pageSize={PAGE_SIZE} onChange={setPage} />
        </div>
      ) : activeTab === 'sites' ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(items as Site[]).map((site) => (
              <SiteCard key={site.id} site={site} />
            ))}
          </div>
          <Pagination page={page} total={total} pageSize={PAGE_SIZE} onChange={setPage} />
        </div>
      ) : activeTab === 'gallery' ? (
        <div className="space-y-4">
          <MasonryGrid
            items={displayedGalleryImages}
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
          <Pagination page={page} total={total} pageSize={PAGE_SIZE} onChange={setPage} />
        </div>
      ) : null}

      {activeTab !== 'badges' ? (
        <div className="flex items-center gap-2 text-xs text-muted/70">
          <Sparkles className="h-3.5 w-3.5" /> 以上内容由运营团队审核后收录，感谢每一位贡献者。
        </div>
      ) : null}

      <GalleryDetailModal
        image={selectedView}
        likePending={selected ? Boolean(likePendingIds[selected.id]) : false}
        onClose={() => setSelected(null)}
        onToggleLike={(target) => void toggleLike(target)}
        onCommentCountChange={handleCommentCountChange}
        favorited={Boolean(selectedView?.favorited)}
        favoritePending={selected ? Boolean(favoritePendingIds?.[selected.id]) : false}
        onToggleFavorite={toggleFavorite ? (target) => void toggleFavorite(target) : undefined}
      />
    </div>
  );
}
