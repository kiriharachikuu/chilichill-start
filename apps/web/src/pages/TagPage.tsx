import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronRight, Globe2, Images, Orbit, RefreshCw, UsersRound } from 'lucide-react';
import type { GalleryImage, TagOverviewResponse } from '@spaceport/shared';
import { api, ApiError } from '../lib/api';
import Button, { buttonClass } from '../components/Button';
import EmptyState from '../components/EmptyState';
import GalleryCard from '../components/GalleryCard';
import GalleryDetailModal from '../components/GalleryDetailModal';
import GroupCard from '../components/GroupCard';
import MasonryGrid from '../components/MasonryGrid';
import SiteCard from '../components/SiteCard';
import { useGalleryInteractions } from '../lib/useGalleryInteractions';

export default function TagPage() {
  const { slug = '' } = useParams();
  const { likePendingIds, resolveLike, toggleLike, handleCommentCountChange, commentCounts, reset } =
    useGalleryInteractions();

  const [data, setData] = useState<TagOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // 画廊卡片点击行为与画廊页一致：打开详情弹窗
  const [selected, setSelected] = useState<GalleryImage | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    setNotFound(false);
    setSelected(null);
    api
      .get<TagOverviewResponse>(`/api/tags/${encodeURIComponent(slug)}/overview`)
      .then((res) => {
        if (!alive) return;
        setData(res);
        reset();
      })
      .catch((error) => {
        if (!alive) return;
        setData(null);
        if (error instanceof ApiError && error.status === 404) setNotFound(true);
        else setFailed(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [slug, reloadKey, reset]);

  const getAspectRatio = useCallback((image: GalleryImage): number | null => {
    if (image.imageWidth && image.imageHeight) {
      return image.imageWidth / image.imageHeight;
    }
    return null;
  }, []);

  const selectedView = selected
    ? {
        ...selected,
        ...resolveLike(selected),
        commentCount: commentCounts[selected.id] ?? selected.commentCount,
      }
    : null;
  const displayedImages = (data?.gallery.items ?? []).map((image) => ({
    ...image,
    ...resolveLike(image),
    commentCount: commentCounts[image.id] ?? image.commentCount,
  }));

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
        <div className="h-32 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="h-56 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
          ))}
        </div>
      </div>
    );
  }

  // 未知 slug：与 NotFoundPage 同风格的 404 提示
  if (notFound) {
    return (
      <div className="mx-auto flex max-w-lg flex-col items-center px-4 py-24 text-center">
        <div className="flex h-20 w-20 items-center justify-center rounded-full border border-white/12 bg-white/[0.04]">
          <Orbit className="h-9 w-9 text-muted" />
        </div>
        <p className="mt-6 font-mono text-6xl font-semibold text-ink/20">404</p>
        <h2 className="mt-3 text-2xl font-semibold text-ink">这个标签不存在</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          标签可能已被删除，或者链接有误。回群舱或画廊继续逛逛吧。
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link to="/groups" className={buttonClass()}>
            返回群舱目录
          </Link>
          <Link to="/gallery" className={buttonClass({ variant: 'secondary' })}>
            去画廊看看
          </Link>
        </div>
      </div>
    );
  }

  if (failed || !data) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
        <EmptyState
          icon={RefreshCw}
          title="标签档案加载失败"
          description="没能读取这个标签的聚合内容，请确认网络后重试。"
          action={
            <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              <RefreshCw className="h-4 w-4" /> 重新加载
            </Button>
          }
        />
      </div>
    );
  }

  const { tag, groups, sites, gallery } = data;

  // 区块标题 + 总数 + 查看更多；空区块整体隐藏
  const sectionHeader = (title: string, total: number, Icon: typeof UsersRound, moreHref: string) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-lg font-semibold text-ink">
        <Icon className="h-4 w-4" style={{ color: tag.color }} />
        {title}
        <span className="text-xs font-normal text-muted">共 {total} 条</span>
      </h3>
      <Link to={moreHref} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
        查看更多 <ChevronRight className="h-4 w-4" />
      </Link>
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-6xl space-y-10 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
      {/* 标签头部：名称 + 主题色 + 三域数量概览 */}
      <div
        className="border border-white/10 bg-white/[0.03] px-5 py-6"
        style={{ borderTopColor: tag.color, borderTopWidth: 4 }}
      >
        <p className="font-mono text-[11px] uppercase tracking-[0.32em] text-muted">Tag Archive</p>
        <h2 className="mt-2 flex items-center gap-2.5 text-2xl font-semibold text-ink sm:text-3xl">
          <span className="h-3.5 w-3.5 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
          {tag.name}
          <span className="font-mono text-sm font-normal text-muted">#{tag.slug}</span>
        </h2>
        <p className="mt-2 text-sm text-muted">
          该标签下共聚合 {groups.total} 个群舱 · {sites.total} 个站点 · {gallery.total} 件作品
        </p>
      </div>

      {/* 群舱区块：列表页 tag 参数接受 id 或 slug，这里传 slug */}
      {groups.total > 0 ? (
        <section className="space-y-4">
          {sectionHeader('群舱', groups.total, UsersRound, `/groups?tag=${encodeURIComponent(tag.slug)}`)}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {groups.items.map((group) => (
              <GroupCard key={group.id} group={group} />
            ))}
          </div>
        </section>
      ) : null}

      {/* 站点区块 */}
      {sites.total > 0 ? (
        <section className="space-y-4">
          {sectionHeader('站点', sites.total, Globe2, `/sites?tag=${encodeURIComponent(tag.slug)}`)}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {sites.items.map((site) => (
              <SiteCard key={site.id} site={site} />
            ))}
          </div>
        </section>
      ) : null}

      {/* 画廊区块：gallery 表的 tag 是精确标签名匹配，传 name */}
      {gallery.total > 0 ? (
        <section className="space-y-4">
          {sectionHeader('画廊', gallery.total, Images, `/gallery?tag=${encodeURIComponent(tag.name)}`)}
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
              />
            )}
          />
        </section>
      ) : null}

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