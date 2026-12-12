// T2.5 铃铛：未读数渲染 / 99+ 封顶 / 聚焦刷新 / 登出清零并停止轮询（mock api 与 auth）
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ToastProvider } from './Toast';
import AppShell from './AppShell';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
  onUnauthorized: () => () => {},
}));

// 可变登录态：测试内切换 user 模拟登录/登出
const authState = vi.hoisted(() => ({
  user: null as null | { id: string; nickname: string; role: string; uid?: number },
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    user: authState.user,
    loading: false,
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

// 登录弹窗与主题切换替换为轻量实现，聚焦铃铛行为本身
vi.mock('./LoginModal', () => ({
  LoginDialogProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./ThemeToggle', () => ({ default: () => null }));

// 探针：渲染当前路径供跳转断言
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-pathname">{location.pathname}</div>;
}

function shellTree(initialPath = '/') {
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <ToastProvider>
        <LocationProbe />
        <AppShell />
      </ToastProvider>
    </MemoryRouter>
  );
}

function unreadCalls(): number {
  return apiMock.get.mock.calls.filter(
    (call) => call[0] === '/api/users/me/notifications/unread-count',
  ).length;
}

describe('AppShell 通知铃铛', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.get.mockResolvedValue({ count: 5 });
    authState.user = { id: 'u1', nickname: '小粉', role: 'MEMBER', uid: 100004 };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    authState.user = null;
  });

  it('登录态渲染铃铛与未读数，点击跳转通知中心', async () => {
    const user = userEvent.setup();
    render(shellTree());

    // 桌面侧栏 + 移动顶栏各一个铃铛，均带未读角标
    const bells = await screen.findAllByLabelText('通知，5 条未读');
    expect(bells).toHaveLength(2);
    expect(screen.getAllByText('5')).toHaveLength(2);

    await user.click(bells[0]);
    expect(screen.getByTestId('location-pathname').textContent).toBe('/notifications');
  });

  it('未读数超过 99 显示 99+', async () => {
    apiMock.get.mockResolvedValue({ count: 120 });
    render(shellTree());
    expect(await screen.findAllByText('99+')).toHaveLength(2);
  });

  it('桌面主导航独立滚动且行高紧凑，退出登录仍可达', async () => {
    render(shellTree());
    await screen.findAllByText('5');

    // 桌面侧栏：视口内固定，仅主导航区滚动
    const sidebar = screen.getByRole('complementary');
    expect(sidebar.className).toContain('overflow-hidden');
    const navigation = screen.getByRole('navigation', { name: '主导航' });
    expect(navigation.className).toContain('overflow-y-auto');
    expect(navigation.className).toContain('min-h-0');

    // 导航项保持紧凑行高 h-10 与 14px 字号
    const homeLink = screen.getByRole('link', { name: /首页/ });
    expect(homeLink.className).toContain('h-10');
    expect(homeLink.className).toContain('text-sm');

    // 底部固定区：账号行 + 退出登录按钮完整保留
    expect(screen.getAllByText('退出登录').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/我的空间 · UID/).length).toBeGreaterThanOrEqual(1);
  });

  it('「发现」二级分组默认收起，展开后可达画廊/群舱/活动/榜单/站点', async () => {
    const user = userEvent.setup();
    render(shellTree());
    await screen.findAllByText('5');

    const sidebar = screen.getByRole('complementary');
    const toggle = within(sidebar).getByRole('button', { name: '发现' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(sidebar).queryByRole('link', { name: /画廊/ })).toBeNull();
    expect(within(sidebar).queryByRole('link', { name: /群舱/ })).toBeNull();
    expect(within(sidebar).queryByRole('link', { name: /站点/ })).toBeNull();

    // 关注动态与我的为一级导航，无需展开分组即可见
    expect(within(sidebar).getByRole('link', { name: /关注动态/ })).toBeTruthy();
    expect(within(sidebar).getByRole('link', { name: '我的ME' })).toBeTruthy();

    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(sidebar).getByRole('link', { name: /画廊/ })).toBeTruthy();
    expect(within(sidebar).getByRole('link', { name: /群舱/ })).toBeTruthy();
    expect(within(sidebar).getByRole('link', { name: /活动/ })).toBeTruthy();
    expect(within(sidebar).getByRole('link', { name: /二创榜单/ })).toBeTruthy();
    expect(within(sidebar).getByRole('link', { name: /站点/ })).toBeTruthy();

    // 再次点击可收起
    await user.click(toggle);
    expect(within(sidebar).queryByRole('link', { name: /画廊/ })).toBeNull();
  });

  it('进入发现组路由时分组自动展开', () => {
    render(shellTree('/rankings'));
    const sidebar = screen.getByRole('complementary');
    const toggle = within(sidebar).getByRole('button', { name: '发现' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(sidebar).getByRole('link', { name: /二创榜单/ })).toBeTruthy();
  });

  it('未登录不渲染铃铛也不请求未读数', async () => {
    authState.user = null;
    render(shellTree());
    // 等登录引导渲染完成，确认无铃铛、无未读数请求
    await screen.findAllByText('登录 / 注册');
    expect(screen.queryByLabelText(/^通知/)).toBeNull();
    expect(unreadCalls()).toBe(0);
  });

  it('窗口重新聚焦时刷新未读数', async () => {
    render(shellTree());
    await screen.findAllByText('5');
    expect(unreadCalls()).toBe(1);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(unreadCalls()).toBe(2));
  });

  it('登出后未读清零且停止轮询', async () => {
    vi.useFakeTimers();
    apiMock.get.mockResolvedValue({ count: 3 });
    const view = render(shellTree());
    // 冲刷初次请求的 microtask
    await act(async () => {});
    expect(screen.getAllByText('3')).toHaveLength(2);
    expect(unreadCalls()).toBe(1);

    // 60s 轮询触发一次刷新
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(unreadCalls()).toBe(2);

    // 登出：角标立即消失
    authState.user = null;
    view.rerender(shellTree());
    expect(screen.queryByText('3')).toBeNull();
    expect(screen.queryByLabelText(/^通知/)).toBeNull();

    // 再推进两个轮询周期，不再发起请求
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(unreadCalls()).toBe(2);
  });
});
