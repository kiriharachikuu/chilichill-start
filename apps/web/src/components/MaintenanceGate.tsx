import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Orbit, Wrench } from 'lucide-react';
import { onMaintenance } from '../lib/api';
import { loadMeta } from '../lib/meta';
import { useAuth } from '../lib/auth';

/**
 * 维护模式全屏页：站点风格视觉，提供管理员登录入口。
 */
function MaintenanceScreen() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 text-center">
      <div className="relative mb-8 flex h-24 w-24 items-center justify-center rounded-full border border-white/12 bg-white/[0.03]">
        <div className="absolute inset-2 animate-[spin_24s_linear_infinite] rounded-full border border-dashed border-amber/30" />
        <Wrench className="h-9 w-9 text-amber" />
      </div>
      <p className="text-[11px] uppercase tracking-[0.32em] text-muted">Under Maintenance</p>
      <h1 className="mt-3 bg-gradient-to-r from-amber via-coral to-aurora bg-clip-text text-3xl font-semibold text-transparent">
        空间站维护中
      </h1>
      <p className="mt-3 max-w-sm text-sm leading-relaxed text-muted">
        站长正在对空间站进行检修升级，期间各舱段暂时关闭。请稍后再来，给你带来不便深表歉意。
      </p>
      <Link to="/login" className="mt-8 text-xs text-muted/60 transition-colors hover:text-muted">
        管理员入口
      </Link>
    </div>
  );
}

/**
 * 维护模式闸门：
 * - 页面加载时经 /api/meta 读取维护开关，非管理员全屏渲染维护页（登录页除外，保证管理员可登入）；
 * - 浏览途中被后端闸门 503 拦截时，经 onMaintenance 事件即时切到维护页；
 * - 管理员（含登录后）不受影响，维护期间仍可正常使用全站与后台。
 */
export default function MaintenanceGate({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  // null = meta 尚未返回，先不渲染站点内容，避免维护开启时闪现真实页面
  const [metaMaintenance, setMetaMaintenance] = useState<boolean | null>(null);
  // 浏览途中被后端 503 拦截触发的即时切换
  const [forced, setForced] = useState(false);

  useEffect(() => onMaintenance(() => setForced(true)), []);

  useEffect(() => {
    let alive = true;
    void loadMeta().then((meta) => {
      if (alive) setMetaMaintenance(meta.maintenance.enabled);
    });
    return () => {
      alive = false;
    };
  }, []);

  const isAdmin = user?.role === 'ADMIN';

  // 管理员登录成功后解除 503 事件触发的维护页
  useEffect(() => {
    if (isAdmin) setForced(false);
  }, [isAdmin]);

  // 登录页始终放行：维护期间管理员需要入口登入
  if (location.pathname === '/login') {
    return <>{children}</>;
  }

  if (metaMaintenance === null) {
    return null;
  }

  if (forced || (metaMaintenance && !loading && !isAdmin)) {
    return <MaintenanceScreen />;
  }

  return <>{children}</>;
}
