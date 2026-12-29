import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  Award,
  Bell,
  BellOff,
  CheckCheck,
  CheckCircle2,
  Heart,
  Images,
  Megaphone,
  MessagesSquare,
  MessageSquare,
  ShieldAlert,
  ShieldCheck,
  Trophy,
  UserPlus,
  UsersRound,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import {
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_TYPE_LABELS,
  type AnyNotificationType,
  type NotificationCategory,
  type NotificationItem,
  type NotificationListResponse,
} from '@spaceport/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime } from '../lib/format';
import { notifyNotificationsChanged } from '../lib/useUnreadNotifications';
import Badge, { type BadgeTone } from '../components/Badge';
import Button from '../components/Button';
import Card from '../components/Card';
import EmptyState from '../components/EmptyState';
import Pagination from '../components/Pagination';
import SectionHeading from '../components/SectionHeading';
import { useToast } from '../components/Toast';

const PAGE_SIZE = 10;

// 全部通知类型的图标与配色（沿用 Badge 色板，处罚类与 PenaltyStatusModule 风格对齐）；
// 轻社交三类新通知（新增关注/关注动态/作品上榜）一并补齐，未知类型仍走 Bell/neutral 兜底
const TYPE_META: Record<AnyNotificationType, { icon: LucideIcon; tone: BadgeTone }> = {
  PENALTY: { icon: ShieldAlert, tone: 'coral' },
  PENALTY_REVOKED: { icon: ShieldCheck, tone: 'mint' },
  SUBMISSION_APPROVED: { icon: CheckCircle2, tone: 'mint' },
  SUBMISSION_REJECTED: { icon: XCircle, tone: 'amber' },
  COMMENT_REPLY: { icon: MessageSquare, tone: 'aurora' },
  COMMENT_RECEIVED: { icon: MessagesSquare, tone: 'aurora' },
  LIKE_RECEIVED: { icon: Heart, tone: 'violet' },
  CREATOR: { icon: Award, tone: 'violet' },
  BADGE_GRANTED: { icon: Award, tone: 'violet' },
  FOLLOW_RECEIVED: { icon: UserPlus, tone: 'mint' },
  FOLLOWED_NEW_WORK: { icon: Images, tone: 'aurora' },
  RANKING_ENTERED: { icon: Trophy, tone: 'amber' },
};

// 分组筛选 tab：全部 + 四类分组；「动态」承接原个人中心「点赞与评论」模块的社交通知
const CATEGORY_TABS: { key: NotificationCategory | null; label: string; icon: LucideIcon }[] = [
  { key: null, label: '全部', icon: Bell },
  { key: 'LIKE', label: NOTIFICATION_CATEGORY_LABELS.LIKE, icon: Heart },
  { key: 'COMMENT', label: NOTIFICATION_CATEGORY_LABELS.COMMENT, icon: MessageSquare },
  { key: 'SOCIAL', label: NOTIFICATION_CATEGORY_LABELS.SOCIAL, icon: UsersRound },
  { key: 'SYSTEM', label: NOTIFICATION_CATEGORY_LABELS.SYSTEM, icon: Megaphone },
];

/** linkUrl 为空时的兜底跳转：处罚类历史通知跳个人中心（处罚模块在 MePage），其余留在本页 */
function fallbackLink(item: NotificationItem): string | null {
  if (item.type === 'PENALTY' || item.type === 'PENALTY_REVOKED') return '/me';
  return null;
}

/** 通知中心：全部站内通知的分页列表，支持分组筛选 / 仅看未读 / 全部已读 / 点击跳转来源 */
export default function NotificationsPage() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  // 页码、分组与「仅看未读」用本地态（个人消息流无分享诉求，不进 URL，交互更轻）
  const [page, setPage] = useState(1);
  const [category, setCategory] = useState<NotificationCategory | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [markingAll, setMarkingAll] = useState(false);
  const listSeqRef = useRef(0);

  const loadNotifications = useCallback(async () => {
    const seq = ++listSeqRef.current;
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<NotificationListResponse>('/api/users/me/notifications', {
        page,
        pageSize: PAGE_SIZE,
        unreadOnly: unreadOnly ? true : undefined,
        category: category ?? undefined,
      });
      if (seq !== listSeqRef.current) return;
      setItems(res.items);
      setTotal(res.total);
    } catch {
      if (seq !== listSeqRef.current) return;
      setFailed(true);
      setItems([]);
      setTotal(0);
    } finally {
      if (seq === listSeqRef.current) setLoading(false);
    }
  }, [page, unreadOnly, category]);

  // 依赖 user.id 而非 user 对象引用，避免上下文重渲染触发重复请求
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!userId) return;
    void loadNotifications();
  }, [userId, loadNotifications, reloadKey]);

  if (authLoading) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="h-16 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
        <div className="h-64 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to={`/login?next=${encodeURIComponent('/notifications')}`} replace />;
  }

  // 点击单条：先 best-effort 标记已读（失败不阻塞跳转），再按 linkUrl / 类型兜底跳转
  const handleItemClick = (item: NotificationItem) => {
    if (!item.readAt) {
      // 乐观置为已读，铃铛未读数经自定义事件即时同步
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id ? { ...entry, readAt: new Date().toISOString() } : entry,
        ),
      );
      api
        .post(`/api/users/me/notifications/${item.id}/read`)
        .catch(() => {
          // 标记失败静默回滚，不影响跳转
          setItems((prev) =>
            prev.map((entry) => (entry.id === item.id ? { ...entry, readAt: null } : entry)),
          );
        })
        .finally(() => notifyNotificationsChanged());
    }
    const target = item.linkUrl ?? fallbackLink(item);
    if (target) navigate(target);
  };

  // 全部已读：幂等接口，成功后重拉列表并广播事件刷新铃铛未读数
  const handleMarkAllRead = async () => {
    if (markingAll) return;
    setMarkingAll(true);
    try {
      await api.post<{ updated: number }>('/api/users/me/notifications/read-all');
      toast.success('全部通知已标记为已读');
      notifyNotificationsChanged();
      setReloadKey((key) => key + 1);
    } catch {
      toast.error('操作失败，请稍后再试');
    } finally {
      setMarkingAll(false);
    }
  };

  const toggleUnreadOnly = () => {
    setUnreadOnly((prev) => !prev);
    setPage(1);
  };

  const selectCategory = (next: NotificationCategory | null) => {
    setCategory(next);
    setPage(1);
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:py-10">
      <SectionHeading
        eyebrow="Notifications"
        title="通知中心"
        description="审核结果、评论回复、点赞与勋章等站内消息都会汇总在这里"
        action={
          <div className="flex items-center gap-2">
            <Button
              variant={unreadOnly ? 'primary' : 'secondary'}
              size="sm"
              onClick={toggleUnreadOnly}
              aria-pressed={unreadOnly}
            >
              仅看未读
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<CheckCheck className="h-3.5 w-3.5" />}
              loading={markingAll}
              onClick={() => void handleMarkAllRead()}
            >
              全部已读
            </Button>
          </div>
        }
      />

      <nav
        aria-label="通知分组"
        className="mt-6 flex flex-wrap items-center gap-1 rounded-2xl border border-white/8 bg-white/[0.03] p-1.5"
      >
        {CATEGORY_TABS.map((tab) => {
          const TabIcon = tab.icon;
          const active = category === tab.key;
          return (
            <button
              key={tab.key ?? 'ALL'}
              type="button"
              onClick={() => selectCategory(tab.key)}
              aria-current={active ? 'true' : undefined}
              className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm transition-colors ${
                active
                  ? 'bg-amber/15 font-bold text-amber'
                  : 'text-muted hover:bg-white/[0.04] hover:text-ink'
              }`}
            >
              <TabIcon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      <Card className="mt-4">
        {loading ? (
          <ul className="divide-y divide-white/8">
            {[0, 1, 2, 3].map((index) => (
              <li key={index} className="h-16 animate-pulse bg-white/[0.02]" />
            ))}
          </ul>
        ) : failed ? (
          <EmptyState
            icon={BellOff}
            title="通知加载失败"
            description="服务暂时不可用，请稍后重试。"
            action={
              <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
                重新加载
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={Bell}
            title={
              unreadOnly
                ? '没有未读通知'
                : category
                  ? `还没有${NOTIFICATION_CATEGORY_LABELS[category]}通知`
                  : '还没有通知'
            }
            description={
              unreadOnly
                ? '所有消息都已读完，去看看画廊的新作品吧。'
                : '收到评论、点赞或审核结果时，消息会出现在这里。'
            }
            action={
              unreadOnly ? (
                <Button variant="secondary" size="sm" onClick={toggleUnreadOnly}>
                  查看全部通知
                </Button>
              ) : (
                <Link to="/gallery" className="text-sm text-amber underline-offset-2 hover:underline">
                  去画廊逛逛
                </Link>
              )
            }
          />
        ) : (
          <ul className="divide-y divide-white/8">
            {items.map((item) => {
              const meta = TYPE_META[item.type] ?? { icon: Bell, tone: 'neutral' as BadgeTone };
              const Icon = meta.icon;
              const unread = !item.readAt;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => handleItemClick(item)}
                    className={`flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-white/[0.03] sm:px-5 ${
                      unread ? '' : 'opacity-70'
                    }`}
                  >
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04]">
                      <Icon className="h-4 w-4 text-muted" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex w-full flex-wrap items-center gap-2">
                        {unread ? (
                          <span aria-label="未读" className="h-2 w-2 shrink-0 rounded-full bg-coral" />
                        ) : null}
                        <span className={`text-sm ${unread ? 'font-bold text-ink' : 'text-muted'}`}>
                          {item.title}
                        </span>
                        <Badge tone={meta.tone}>{NOTIFICATION_TYPE_LABELS[item.type] ?? '系统通知'}</Badge>
                        <span className="ml-auto font-mono text-[11px] text-muted/80">
                          {formatDateTime(item.createdAt)}
                        </span>
                      </span>
                      {item.content ? (
                        <span className="mt-1 line-clamp-2 block break-words text-xs leading-relaxed text-muted">
                          {item.content}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!loading && !failed && total > PAGE_SIZE ? (
          <div className="border-t border-white/8 px-4 py-3 sm:px-5">
            <Pagination
              flush
              navFirst
              page={page}
              total={total}
              pageSize={PAGE_SIZE}
              onChange={setPage}
              label="条通知"
            />
          </div>
        ) : null}
      </Card>
    </div>
  );
}
