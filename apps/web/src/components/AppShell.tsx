import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  CalendarDays,
  LayoutDashboard,
  Users,
  Globe2,
  Images,
  PenSquare,
  UserCircle,
  Menu,
  X,
  ChevronRight,
  ChevronDown,
  Compass,
  ShieldCheck,
  LogOut,
  Heart,
  Gavel,
  Rss,
  Search,
  Trophy,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { onUnauthorized } from '../lib/api';
import { useUnreadNotificationCount } from '../lib/useUnreadNotifications';
import { PERMISSIONS, hasPermission, spaceHref } from '@spaceport/shared';
import { LoginDialogProvider } from './LoginModal';
import { useToast } from './Toast';
import ThemeToggle from './ThemeToggle';

interface NavItem {
  to: string;
  label: string;
  english: string;
  icon: ReactNode;
}

const navItems: NavItem[] = [
  { to: '/', label: '首页', english: 'HOME', icon: <LayoutDashboard className="h-5 w-5" /> },
];

/** 「发现」二级分组：浏览型入口，画廊 / 群舱 / 活动 / 二创榜单 / 站点 */
const discoverItems: NavItem[] = [
  { to: '/gallery', label: '画廊', english: 'GALLERY', icon: <Images className="h-5 w-5" /> },
  { to: '/groups', label: '群舱', english: 'GROUPS', icon: <Users className="h-5 w-5" /> },
  { to: '/activities', label: '活动', english: 'EVENTS', icon: <CalendarDays className="h-5 w-5" /> },
  { to: '/rankings', label: '二创榜单', english: 'CHARTS', icon: <Trophy className="h-5 w-5" /> },
  { to: '/sites', label: '站点', english: 'SITES', icon: <Globe2 className="h-5 w-5" /> },
];

const authNavItems: NavItem[] = [
  { to: '/feed', label: '关注动态', english: 'FEED', icon: <Rss className="h-5 w-5" /> },
  { to: '/me', label: '我的', english: 'ME', icon: <UserCircle className="h-5 w-5" /> },
];

/** 「发现」组覆盖的路由前缀：命中任一前缀时分组自动展开 */
const discoverRoutes = ['/gallery', '/groups', '/activities', '/rankings', '/sites'];

/** 通知铃铛入口：仅登录态渲染，未读数以红底数字角标展示（>99 显示 99+） */
function NotificationBellLink({ count }: { count: number }) {
  return (
    <Link
      to="/notifications"
      aria-label={count > 0 ? `通知，${count} 条未读` : '通知'}
      className="relative flex h-9 w-9 shrink-0 items-center justify-center border border-ink bg-white text-ink transition-colors hover:bg-amber-50"
    >
      <Bell className="h-4 w-4" />
      {count > 0 ? (
        <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-coral px-1 font-mono text-[9px] font-bold leading-none text-white">
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </Link>
  );
}

export default function AppShell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const { user, logout, refresh } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  // 侧栏搜索框输入态：提交后跳转搜索结果页（关键词经 encodeURIComponent 转义）
  const [searchText, setSearchText] = useState('');
  const isAuthenticated = Boolean(user);
  // 铃铛未读数：登录即拉取，60s 轮询 + 聚焦刷新 + 已读事件同步，登出清零
  const unreadCount = useUnreadNotificationCount(user);
  // 后台管理入口：审核组（MODERATOR）及以上可见，与权限配置表 review:view 对齐
  const canAccessAdmin = hasPermission(user?.role, PERMISSIONS.REVIEW_VIEW);

  // 「发现」二级分组：进入组内路由（含详情页）时自动展开，其余由用户手动开合
  const [discoverOpen, setDiscoverOpen] = useState(() =>
    discoverRoutes.some((route) => location.pathname.startsWith(route)),
  );
  useEffect(() => {
    if (discoverRoutes.some((route) => location.pathname.startsWith(route))) {
      setDiscoverOpen(true);
    }
  }, [location.pathname]);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  // 全站搜索提交：空关键词跳 /search 展示输入引导态
  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    const keyword = searchText.trim();
    navigate(keyword ? `/search?q=${encodeURIComponent(keyword)}` : '/search');
  };

  // 401 统一处理：任一业务接口返回 401（JWT 过期）时清理本地登录态并引导重新登录。
  // 匿名状态下的 401（如未登录点赞）不触发，由调用方自行提示；并发 401 两秒内只处理一次。
  const lastUnauthorizedAtRef = useRef(0);
  useEffect(() => {
    if (!user) return undefined;
    return onUnauthorized(() => {
      const now = Date.now();
      if (now - lastUnauthorizedAtRef.current < 2000) return;
      lastUnauthorizedAtRef.current = now;
      // /api/auth/me 返回空会话 → 本地 user 置空；admin 页面随 ProtectedAdminRoute 自动跳回登录页
      void refresh();
      toast.error('登录状态已过期，请重新登录');
      if (location.pathname !== '/login' && !loginOpen) {
        setLoginOpen(true);
      }
    });
  }, [user, location.pathname, loginOpen, refresh, toast]);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    document.addEventListener('keydown', handleKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileOpen]);

  return (
    <LoginDialogProvider loginOpen={loginOpen} setLoginOpen={setLoginOpen}>
      <div className="min-h-screen bg-space-50 text-ink">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[230px] flex-col overflow-hidden border-r-2 border-ink bg-white lg:flex">
        <div className="shrink-0 border-b border-ink px-5 py-4">
          <Link to="/" className="flex min-w-0 items-center gap-3">
            <img src="/logo.png" alt="厚嘴唇空间站" className="h-10 w-10 shrink-0 object-contain" />
            <div className="min-w-0">
              <p className="truncate text-[15px] font-black leading-tight tracking-[-0.03em]">厚嘴唇空间站</p>
              <p className="mt-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-amber">
                Route Board
              </p>
            </div>
          </Link>
        </div>

        {/* 全站搜索入口：回车提交跳转 /search?q= */}
        <form onSubmit={handleSearchSubmit} role="search" className="shrink-0 border-b border-ink px-4 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-space-300" />
            <input
              type="search"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="搜索群 / 站点 / 作品…"
              aria-label="全站搜索"
              maxLength={50}
              className="h-9 w-full border border-space-200 bg-space-50 pl-9 pr-3 text-xs font-bold text-ink transition-colors placeholder:font-normal placeholder:text-muted focus:border-amber focus:bg-white focus:outline-none"
            />
          </div>
        </form>

        <nav aria-label="主导航" className="min-h-0 flex-1 overflow-y-auto px-0 py-4">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                [
                  'flex h-10 items-center justify-between border-l-4 px-5 text-sm font-extrabold transition-colors',
                  isActive
                    ? 'border-amber bg-amber-50 text-amber-600'
                    : 'border-transparent text-space-600 hover:bg-space-50 hover:text-ink',
                ].join(' ')
              }
            >
              <span className="flex items-center gap-3">
                {item.icon}
                {item.label}
              </span>
              <span className="font-mono text-[9px] font-bold text-space-300">{item.english}</span>
            </NavLink>
          ))}

          {/* 「发现」二级分组：收纳画廊 / 群舱 / 活动 / 二创榜单 / 站点 */}
          <button
            type="button"
            onClick={() => setDiscoverOpen((open) => !open)}
            aria-expanded={discoverOpen}
            className="flex h-10 w-full items-center justify-between border-l-4 border-transparent px-5 text-sm font-extrabold text-space-600 transition-colors hover:bg-space-50 hover:text-ink"
          >
            <span className="flex items-center gap-3">
              <Compass className="h-5 w-5" />
              发现
            </span>
            <ChevronDown
              className={`h-4 w-4 text-space-300 transition-transform ${discoverOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {discoverOpen && (
            <>
              {discoverItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    [
                      'flex h-10 items-center justify-between border-l-4 pl-10 pr-5 text-sm font-bold transition-colors',
                      isActive
                        ? 'border-amber bg-amber-50 text-amber-600'
                        : 'border-transparent text-space-600 hover:bg-space-50 hover:text-ink',
                    ].join(' ')
                  }
                >
                  <span className="flex items-center gap-3">
                    {item.icon}
                    {item.label}
                  </span>
                  <span className="font-mono text-[9px] font-bold text-space-300">{item.english}</span>
                </NavLink>
              ))}
            </>
          )}

          {isAuthenticated &&
            authNavItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  [
                    'flex h-10 items-center justify-between border-l-4 px-5 text-sm font-extrabold transition-colors',
                    isActive
                      ? 'border-amber bg-amber-50 text-amber-600'
                      : 'border-transparent text-space-600 hover:bg-space-50 hover:text-ink',
                  ].join(' ')
                }
              >
                <span className="flex items-center gap-3">
                  {item.icon}
                  {item.label}
                </span>
                <span className="font-mono text-[9px] font-bold text-space-300">{item.english}</span>
              </NavLink>
            ))}

        </nav>

        {isAuthenticated ? (
          <div className="shrink-0 space-y-2 px-4 pb-3">
            {canAccessAdmin && (
              <Link
                to="/admin"
                className="flex h-10 w-full items-center justify-center gap-2 border border-ink bg-white text-sm font-black text-ink transition-colors hover:bg-amber-50"
              >
                <ShieldCheck className="h-4 w-4" />
                管理后台
              </Link>
            )}
            <Link
              to="/submit"
              className="flex h-10 w-full items-center justify-center gap-2 bg-ink text-sm font-black text-white transition-colors hover:bg-amber-600"
            >
              <PenSquare className="h-4 w-4" />
              投稿
            </Link>
          </div>
        ) : null}

        <div className="shrink-0 border-t border-ink p-4">
          {isAuthenticated ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden border border-ink bg-white font-black">
                  {user?.avatarUrl ? (
                    <img src={user.avatarUrl} alt={`${user.nickname} 的头像`} className="h-full w-full object-cover" />
                  ) : (
                    user?.nickname?.[0] ?? '我'
                  )}
                </div>
                <div className="min-w-0">
                  <p className="truncate font-bold">{user?.nickname}</p>
                  {user?.uid != null ? (
                    <Link to={spaceHref(user.uid)} className="text-[10px] text-muted underline-offset-2 hover:text-amber hover:underline">
                      我的空间 · UID {user.uid}
                    </Link>
                  ) : (
                    <p className="text-[10px] text-muted">欢迎回到航线</p>
                  )}
                </div>
              </div>
              {/* 通知铃铛 / 夜间切换与操作按钮同行：主按钮占满剩余宽度，其余为小方块 */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={logout}
                  className="flex h-9 flex-1 items-center justify-center gap-2 border border-ink bg-white text-xs font-bold transition-colors hover:bg-ink hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  退出登录
                </button>
                <NotificationBellLink count={unreadCount} />
                <ThemeToggle className="h-9 w-9" />
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLoginOpen(true)}
                className="flex h-10 flex-1 items-center justify-center bg-ink text-sm font-black text-white transition-colors hover:bg-amber-600"
              >
                登录 / 注册
              </button>
              {/* ! 前缀覆盖组件内默认 h-9 w-9，与登录按钮同高 */}
              <ThemeToggle className="!h-10 !w-10" />
            </div>
          )}
        </div>
      </aside>

      <div className="relative flex min-w-0 flex-col lg:min-h-screen lg:pl-[230px]">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b-2 border-ink bg-white px-4 lg:hidden">
          <img src="/logo.png" alt="厚嘴唇空间站" className="h-9 w-9 shrink-0 object-contain" />
          <Link to="/" className="min-w-0 flex-1">
            <p className="truncate text-sm font-black leading-tight">厚嘴唇空间站</p>
            <p className="font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-amber">
              Route Board
            </p>
          </Link>
          {/* 移动端搜索入口：进入搜索页后在页内输入关键词 */}
          <Link
            to="/search"
            aria-label="搜索"
            className="flex h-9 w-9 shrink-0 items-center justify-center border border-ink bg-white text-ink"
          >
            <Search className="h-5 w-5" />
          </Link>
          {/* 移动端通知铃铛：仅登录态显示，与桌面侧栏共用未读数 */}
          {isAuthenticated ? <NotificationBellLink count={unreadCount} /> : null}
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="打开导航菜单"
            className="flex h-9 w-9 items-center justify-center border border-ink bg-white text-ink"
          >
            <Menu className="h-5 w-5" />
          </button>
        </header>

        <main
          key={location.pathname}
          className={`min-w-0 flex-1${location.pathname === '/redirect' ? '' : ' animate-fade-up'}`}
        >
          <Outlet />
        </main>

        <footer className="mt-auto border-t border-space-200 bg-white px-5 py-6 text-xs text-muted">
          <div className="mx-auto flex max-w-6xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex items-center gap-1.5">
                <Heart className="h-3.5 w-3.5 text-amber" />
                厚嘴唇空间站
              </span>
              <Link to="/about" className="underline-offset-2 transition-colors hover:text-amber hover:underline">
                关于本站
              </Link>
              <Link to="/terms" className="underline-offset-2 transition-colors hover:text-amber hover:underline">
                用户协议
              </Link>
              <Link to="/privacy" className="underline-offset-2 transition-colors hover:text-amber hover:underline">
                隐私政策
              </Link>
              <Link to="/developers" className="underline-offset-2 transition-colors hover:text-amber hover:underline">
                开放平台
              </Link>
              <Link to="/blackhouse" className="underline-offset-2 transition-colors hover:text-amber hover:underline">
                小黑屋
              </Link>
            </p>
            <p>内容由粉丝投稿，本站不代表官方立场</p>
          </div>
        </footer>
      </div>

      <div
        className={`fixed inset-0 z-[70] lg:hidden ${mobileOpen ? '' : 'pointer-events-none'}`}
        aria-hidden={!mobileOpen}
      >
        <div
          className={`absolute inset-0 bg-ink/35 transition-opacity duration-300 ${
            mobileOpen ? 'opacity-100' : 'opacity-0'
          }`}
          onClick={() => setMobileOpen(false)}
        />
        <aside
          className={`absolute inset-y-0 right-0 flex w-[84%] max-w-sm flex-col border-l-2 border-ink bg-white transition-transform duration-300 ease-out ${
            mobileOpen ? 'translate-x-0' : 'translate-x-full'
          }`}
        >
          <div className="flex items-start justify-between border-b border-ink px-5 pb-4 pt-5">
            <div>
              <p className="font-mono text-[11px] italic text-amber">fan archive</p>
              <h2 className="mt-1 text-2xl font-black tracking-[-0.06em]">航线索引</h2>
            </div>
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="关闭导航菜单"
              className="flex h-9 w-9 items-center justify-center border border-ink bg-white text-ink"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <nav aria-label="航线索引" className="min-h-0 flex-1 overflow-y-auto py-3">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  [
                    'flex h-14 items-center justify-between border-b border-space-200 px-5 text-lg font-black transition-colors',
                    isActive
                      ? 'border-l-4 border-amber bg-amber-50 text-amber-600'
                      : 'border-l-4 border-transparent text-space-700 hover:bg-space-50',
                  ].join(' ')
                }
              >
                <span className="flex items-center gap-3">
                  {item.icon}
                  {item.label}
                </span>
                <ChevronRight className="h-4 w-4 text-space-300" />
              </NavLink>
            ))}

            {/* 「发现」二级分组（移动端抽屉）：与桌面侧栏同结构 */}
            <button
              type="button"
              onClick={() => setDiscoverOpen((open) => !open)}
              aria-expanded={discoverOpen}
              className="flex h-14 w-full items-center justify-between border-b border-space-200 px-5 text-lg font-black text-space-700 transition-colors"
            >
              <span className="flex items-center gap-3">
                <Compass className="h-5 w-5" />
                发现
              </span>
              <ChevronDown
                className={`h-4 w-4 text-space-300 transition-transform ${discoverOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {discoverOpen && (
              <>
                {discoverItems.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={({ isActive }) =>
                      [
                        'flex h-14 items-center justify-between border-b border-space-200 pl-12 pr-5 text-lg font-black transition-colors',
                        isActive
                          ? 'border-l-4 border-amber bg-amber-50 text-amber-600'
                          : 'border-l-4 border-transparent text-space-700 hover:bg-space-50',
                      ].join(' ')
                    }
                  >
                    <span className="flex items-center gap-3">
                      {item.icon}
                      {item.label}
                    </span>
                    <ChevronRight className="h-4 w-4 text-space-300" />
                  </NavLink>
                ))}
              </>
            )}

            {isAuthenticated &&
              authNavItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    [
                      'flex h-14 items-center justify-between border-b border-space-200 px-5 text-lg font-black transition-colors',
                      isActive
                        ? 'border-l-4 border-amber bg-amber-50 text-amber-600'
                        : 'border-l-4 border-transparent text-space-700 hover:bg-space-50',
                    ].join(' ')
                  }
                >
                  <span className="flex items-center gap-3">
                    {item.icon}
                    {item.label}
                  </span>
                  <ChevronRight className="h-4 w-4 text-space-300" />
                </NavLink>
              ))}

          </nav>

          <div className="border-t-2 border-ink p-4">
            {isAuthenticated ? (
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden border border-ink font-black">
                    {user?.avatarUrl ? (
                      <img src={user.avatarUrl} alt={`${user.nickname} 的头像`} className="h-full w-full object-cover" />
                    ) : (
                      user?.nickname?.[0] ?? '我'
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">{user?.nickname}</p>
                    {user?.uid != null ? (
                      <Link
                        to={spaceHref(user.uid)}
                        onClick={() => setMobileOpen(false)}
                        className="text-[10px] text-muted underline-offset-2 hover:text-amber hover:underline"
                      >
                        我的空间 · UID {user.uid}
                      </Link>
                    ) : (
                      <p className="text-[10px] text-muted">已登录</p>
                    )}
                  </div>
                </div>
                <div className={`grid gap-2 ${canAccessAdmin ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  {canAccessAdmin && (
                    <Link
                      to="/admin"
                      onClick={() => setMobileOpen(false)}
                      className="flex h-11 items-center justify-center gap-1.5 border border-ink text-sm font-black transition-colors hover:bg-amber-50"
                    >
                      <ShieldCheck className="h-4 w-4" />
                      管理后台
                    </Link>
                  )}
                  <Link
                    to="/submit"
                    onClick={() => setMobileOpen(false)}
                    className="flex h-11 items-center justify-center gap-1.5 bg-ink text-sm font-black text-white transition-colors hover:bg-amber-600"
                  >
                    <PenSquare className="h-4 w-4" />
                    投稿
                  </Link>
                </div>
                <button
                  type="button"
                  onClick={logout}
                  className="flex h-11 w-full items-center justify-center gap-2 border border-ink text-sm font-bold hover:bg-ink hover:text-white"
                >
                  <LogOut className="h-4 w-4" />
                  退出登录
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  setLoginOpen(true);
                }}
                className="flex h-11 w-full items-center justify-center bg-ink text-sm font-black text-white hover:bg-amber-600"
              >
                登录 / 注册
              </button>
            )}
          </div>
        </aside>
      </div>
      </div>
    </LoginDialogProvider>
  );
}
