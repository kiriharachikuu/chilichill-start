import { Suspense, lazy, useEffect, useRef } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import AppShell from './components/AppShell';
import MaintenanceGate from './components/MaintenanceGate';
import ProtectedAdminRoute from './components/ProtectedAdminRoute';
import { ToastProvider } from './components/Toast';
import { AuthProvider, useAuth } from './lib/auth';
import HomePage from './pages/HomePage';
import GroupsPage from './pages/GroupsPage';
import GroupDetailPage from './pages/GroupDetailPage';
import SitesPage from './pages/SitesPage';
import BlackhousePage from './pages/BlackhousePage';
import ActivitiesPage from './pages/ActivitiesPage';
import ActivityDetailPage from './pages/ActivityDetailPage';
import GalleryPage from './pages/GalleryPage';
import SpacePage from './pages/SpacePage';
import LoginPage from './pages/LoginPage';
import OAuthAuthorizePage from './pages/OAuthAuthorizePage';
import ExternalRedirectPage from './pages/ExternalRedirectPage';
import SubmitPage from './pages/SubmitPage';
import MePage from './pages/MePage';
import AboutPage from './pages/AboutPage';
import DevelopersPage from './pages/DevelopersPage';
import PrivacyPage from './pages/PrivacyPage';
import TermsPage from './pages/TermsPage';
import NotFoundPage from './pages/NotFoundPage';

// 控制舱整组按需加载：普通访客无需下载后台代码
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout'));
const AdminDashboardPage = lazy(() => import('./pages/admin/AdminDashboardPage'));
import { useLocation as useVisitLocation } from 'react-router-dom';
import { useEffect as useVisitEffect, useRef as useVisitRef } from 'react';
const AdminVisitorsPage = lazy(() => import('./pages/admin/AdminVisitorsPage'));
function VisitTracker(){
  const {pathname}=useVisitLocation();
  const previous=useVisitRef('');
  useVisitEffect(()=>{
    if(previous.current===pathname)return;
    const first=!previous.current;
    previous.current=pathname;
    const name=pathname==='/'?'home':/^\/groups\/[^/]+$/.test(pathname)?'group':/^\/activities\/[^/]+$/.test(pathname)?'activity':/^\/space\/[^/]+$/.test(pathname)?'space':pathname.slice(1);
    if(!/^(home|group|groups|sites|activities|activity|gallery|about|login|terms|privacy|developers|blackhouse|space|me|submit)$/.test(name))return;
    const source=!first||document.referrer.startsWith(location.origin+'/')?'站内':!document.referrer?'直接':/bing\.|baidu\.|google\./i.test(document.referrer)?'搜索':'外部';
    void fetch('/api/visits',{method:'POST',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,source})}).catch(()=>{});
  },[pathname]);
  return null;
}
const AdminReviewPage = lazy(() => import('./pages/admin/AdminReviewPage'));
const AdminContentPage = lazy(() => import('./pages/admin/AdminContentPage'));
const AdminActivitiesPage = lazy(() => import('./pages/admin/AdminActivitiesPage'));
const AdminReportsPage = lazy(() => import('./pages/admin/AdminReportsPage'));
const AdminPenaltiesPage = lazy(() => import('./pages/admin/AdminPenaltiesPage'));
const AdminSettingsPage = lazy(() => import('./pages/admin/AdminSettingsPage'));
const AdminQQBotPage = lazy(() => import('./pages/admin/AdminQQBotPage'));
const AdminTagsPage = lazy(() => import('./pages/admin/AdminTagsPage'));
const AdminRulesPage = lazy(() => import('./pages/admin/AdminRulesPage'));
const CreatorPage = lazy(() => import('./pages/CreatorPage'));
const AdminUsersPage = lazy(() => import('./pages/admin/AdminUsersPage'));
const AdminOAuthAppsPage = lazy(() => import('./pages/admin/AdminOAuthAppsPage'));
const AdminBadgesPage = lazy(() => import('./pages/admin/AdminBadgesPage'));

// 方向一新增页面：懒加载拆分首屏体积
const SearchPage = lazy(() => import('./pages/SearchPage'));
const TagPage = lazy(() => import('./pages/TagPage'));

// 方向二：通知中心（铃铛入口，登录后可见）
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));

// 轻社区：关注动态（登录可见）与二创榜单（公开），懒加载拆分首屏体积
const FeedPage = lazy(() => import('./pages/FeedPage'));
const RankingsPage = lazy(() => import('./pages/RankingsPage'));

// 懒加载页面的占位骨架
const pageFallback = (
  <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
    <div className="h-16 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
    <div className="h-64 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
  </div>
);

// ===== 首屏 boot 层控制 =====
// 计时起点为 JS 模块初始化（HTML 静态层在此之前已由纯 CSS 播放）
const BOOT_START = Date.now();
const MIN_BOOT_MS = 1500; // 最短展示时长，保证入场动画完整、退场不闪烁
const BOOT_TIMEOUT_MS = 4000; // 超时兜底：资源迟迟未就绪也强制结束

// index.html 的静态 boot 层一直播到 React 宣告"就绪"：
// 结束条件 = 认证初始化完成（首个全局请求返回）且已满足最短展示时长；
// 超时兜底 = auth 卡死 4s 后强制结束（另有 CSS 9s 纯动画兜底覆盖 JS 失效场景）
function BootController() {
  const { loading } = useAuth();
  const finishedRef = useRef(false);

  useEffect(() => {
    const el = document.getElementById('boot-screen');
    if (!el || finishedRef.current) return;

    const finish = () => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      el.classList.add('is-done');
      const remove = () => el.remove();
      el.addEventListener('transitionend', remove, { once: true });
      // transitionend 可能因标签页后台等场景不触发，补一个移除兜底
      window.setTimeout(remove, 900);
    };

    if (loading) {
      const timer = window.setTimeout(finish, BOOT_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }
    const wait = Math.max(0, MIN_BOOT_MS - (Date.now() - BOOT_START));
    const timer = window.setTimeout(finish, wait);
    return () => window.clearTimeout(timer);
  }, [loading]);

  return null;
}

export default function App() {
  return (
    <AuthProvider>
      <BootController />
      <BrowserRouter>
        <MaintenanceGate>
          <ToastProvider>
            <><VisitTracker/>
            <Routes>
            <Route element={<AppShell />}>
              <Route index element={<HomePage />} />
              <Route path="groups" element={<GroupsPage />} />
              <Route path="groups/:id" element={<GroupDetailPage />} />
              <Route path="sites" element={<SitesPage />} />
              <Route path="blackhouse" element={<BlackhousePage />} />
              <Route path="activities" element={<ActivitiesPage />} />
              <Route path="activities/:id" element={<ActivityDetailPage />} />
              <Route path="gallery" element={<GalleryPage />} />
              <Route path="gallery/submit" element={<Navigate to="/submit?tab=gallery" replace />} />
              <Route
                path="search"
                element={
                  <Suspense fallback={pageFallback}>
                    <SearchPage />
                  </Suspense>
                }
              />
              <Route
                path="tag/:slug"
                element={
                  <Suspense fallback={pageFallback}>
                    <TagPage />
                  </Suspense>
                }
              />
              <Route
                path="notifications"
                element={
                  <Suspense fallback={pageFallback}>
                    <NotificationsPage />
                  </Suspense>
                }
              />
              <Route
                path="feed"
                element={
                  <Suspense fallback={pageFallback}>
                    <FeedPage />
                  </Suspense>
                }
              />
              <Route
                path="rankings"
                element={
                  <Suspense fallback={pageFallback}>
                    <RankingsPage />
                  </Suspense>
                }
              />
              <Route path="submit" element={<SubmitPage />} />
              <Route path="me/creator" element={<CreatorPage />} />
              <Route path="me" element={<MePage />} />
              <Route path="space/:uid" element={<SpacePage />} />
              <Route path="login" element={<LoginPage />} />
              <Route path="oauth/authorize" element={<OAuthAuthorizePage />} />
              <Route path="redirect" element={<ExternalRedirectPage />} />
              <Route path="about" element={<AboutPage />} />
              <Route path="developers" element={<DevelopersPage />} />
              <Route path="privacy" element={<PrivacyPage />} />
              <Route path="terms" element={<TermsPage />} />

              <Route path="admin" element={<ProtectedAdminRoute />}>
                <Route element={<AdminLayout />}>
                  <Route index element={<AdminDashboardPage />} />
                  <Route path="visitors" element={<AdminVisitorsPage />} />
                  <Route path="review" element={<AdminReviewPage />} />
                  <Route path="content" element={<AdminContentPage />} />
                  <Route path="activities" element={<AdminActivitiesPage />} />
                  <Route path="reports" element={<AdminReportsPage />} />
                  <Route path="penalties" element={<AdminPenaltiesPage />} />
                  <Route path="settings" element={<AdminSettingsPage />} />
                  <Route path="qq-bot" element={<AdminQQBotPage />} />
                  <Route path="tags" element={<AdminTagsPage />} />
                  <Route path="rules" element={<AdminRulesPage />} />
                  <Route path="creators" element={<CreatorPage admin />} />
                  <Route path="users" element={<AdminUsersPage />} />
                  <Route path="oauth-apps" element={<AdminOAuthAppsPage />} />
                  <Route path="badges" element={<AdminBadgesPage />} />
                </Route>
              </Route>

              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes></>
          </ToastProvider>
        </MaintenanceGate>
      </BrowserRouter>
    </AuthProvider>
  );
}
