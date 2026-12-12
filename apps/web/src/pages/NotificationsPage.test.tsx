// T2.5 通知中心：列表渲染 / 全部已读 / 点击标记已读并跳转 / 仅看未读 / 分组筛选（mock api + router）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { NotificationItem, NotificationListResponse } from '@spaceport/shared';
import { ToastProvider } from '../components/Toast';
import NotificationsPage from './NotificationsPage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

// 稳定的 user 对象引用，贴近真实 AuthProvider 行为
const mockUser = vi.hoisted(() => ({ id: 'u1', nickname: '小粉', role: 'MEMBER' }));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({ user: mockUser, loading: false }),
}));

function makeNotification(
  overrides: Partial<NotificationItem> & { id: string },
): NotificationItem {
  return {
    type: 'COMMENT_REPLY',
    title: `通知 ${overrides.id}`,
    content: '通知内容',
    linkUrl: null,
    readAt: null,
    createdAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

const listResponse: NotificationListResponse = {
  items: [
    makeNotification({
      id: 'n1',
      type: 'COMMENT_REPLY',
      title: '桃桃 回复了你的评论',
      content: '活动现场见！',
      linkUrl: '/gallery?focus=img-9',
    }),
    makeNotification({
      id: 'n2',
      type: 'PENALTY',
      title: '账号处罚通知',
      content: '禁言 7 天',
      linkUrl: null,
      readAt: '2026-12-02T10:00:00Z',
    }),
    makeNotification({
      id: 'n3',
      type: 'BADGE_GRANTED',
      title: '获得新勋章',
      linkUrl: '/space/u1?tab=badges',
    }),
  ],
  total: 3,
  page: 1,
  pageSize: 10,
};

// 探针：渲染当前 URL 供跳转断言
function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location">{`${location.pathname}${location.search}`}</div>
  );
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/notifications']}>
      <ToastProvider>
        <LocationProbe />
        <NotificationsPage />
      </ToastProvider>
    </MemoryRouter>,
  );
}

function listCalls(): Array<Record<string, unknown>> {
  return apiMock.get.mock.calls
    .filter((call) => call[0] === '/api/users/me/notifications')
    .map((call) => (call[1] ?? {}) as Record<string, unknown>);
}

describe('NotificationsPage 通知中心', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/users/me/notifications'
        ? Promise.resolve(listResponse)
        : Promise.reject(new Error(`未预期的请求 ${url}`)),
    );
    apiMock.post.mockResolvedValue({ updated: 3 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('渲染通知列表：标题、类型标签与未读标识', async () => {
    renderPage();
    await screen.findByText('桃桃 回复了你的评论');

    expect(screen.getByText('评论被回复')).toBeInTheDocument();
    expect(screen.getByText('处罚通知')).toBeInTheDocument();
    expect(screen.getByText('获得勋章')).toBeInTheDocument();
    // n1/n3 未读、n2 已读 → 两个未读圆点
    expect(screen.getAllByLabelText('未读')).toHaveLength(2);
    expect(listCalls()[0]).toMatchObject({ page: 1, pageSize: 10 });
  });

  it('点击未读通知：标记已读并跳转 linkUrl', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('桃桃 回复了你的评论');

    await user.click(screen.getByText('桃桃 回复了你的评论'));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/api/users/me/notifications/n1/read'),
    );
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/gallery?focus=img-9'),
    );
  });

  it('历史处罚通知 linkUrl 为空时兜底跳转 /me，已读通知不再重复标记', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('账号处罚通知');

    await user.click(screen.getByText('账号处罚通知'));

    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/me'),
    );
    expect(apiMock.post).not.toHaveBeenCalledWith('/api/users/me/notifications/n2/read');
  });

  it('全部已读：调用 read-all 后重新拉取列表', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('桃桃 回复了你的评论');
    expect(listCalls()).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '全部已读' }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/api/users/me/notifications/read-all'),
    );
    await waitFor(() => expect(listCalls()).toHaveLength(2));
    expect(await screen.findByText('全部通知已标记为已读')).toBeInTheDocument();
  });

  it('仅看未读：切换后携带 unreadOnly 重新请求', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('桃桃 回复了你的评论');
    expect(listCalls()[0].unreadOnly).toBeUndefined();

    await user.click(screen.getByRole('button', { name: '仅看未读' }));

    await waitFor(() => expect(listCalls()[1]).toMatchObject({ unreadOnly: true, page: 1 }));
  });

  it('分组筛选：切换 点赞/动态/系统 携带 category 重新请求，回到全部则不带', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('桃桃 回复了你的评论');
    expect(listCalls()[0].category).toBeUndefined();
    expect(screen.getByRole('button', { name: '全部' }).getAttribute('aria-current')).toBe('true');

    await user.click(screen.getByRole('button', { name: '点赞' }));
    await waitFor(() => expect(listCalls()[1]).toMatchObject({ category: 'LIKE', page: 1 }));
    expect(screen.getByRole('button', { name: '点赞' }).getAttribute('aria-current')).toBe('true');

    await user.click(screen.getByRole('button', { name: '动态' }));
    await waitFor(() => expect(listCalls()[2]).toMatchObject({ category: 'SOCIAL', page: 1 }));

    await user.click(screen.getByRole('button', { name: '系统' }));
    await waitFor(() => expect(listCalls()[3]).toMatchObject({ category: 'SYSTEM', page: 1 }));

    await user.click(screen.getByRole('button', { name: '全部' }));
    await waitFor(() => expect(listCalls()[4].category).toBeUndefined());
    expect(screen.getByRole('button', { name: '全部' }).getAttribute('aria-current')).toBe('true');
  });

  it('轻社区三类新通知（新增关注/关注动态/作品上榜）渲染对应标签与未读标识', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/users/me/notifications'
        ? Promise.resolve({
            items: [
              makeNotification({
                id: 's1',
                type: 'FOLLOW_RECEIVED',
                title: '阿澈 关注了你',
                linkUrl: '/space/8',
              }),
              makeNotification({
                id: 's2',
                type: 'FOLLOWED_NEW_WORK',
                title: '桃桃 发布了新作品',
                linkUrl: '/gallery?focus=img-2',
              }),
              makeNotification({
                id: 's3',
                type: 'RANKING_ENTERED',
                title: '你的作品进入本周榜单',
                linkUrl: '/rankings',
              }),
            ],
            total: 3,
            page: 1,
            pageSize: 10,
          })
        : Promise.reject(new Error(`未预期的请求 ${url}`)),
    );
    renderPage();

    await screen.findByText('阿澈 关注了你');
    expect(screen.getByText('新增关注')).toBeInTheDocument();
    expect(screen.getByText('关注动态')).toBeInTheDocument();
    expect(screen.getByText('作品上榜')).toBeInTheDocument();
    // 三条均未读；既有 8 类元信息不受影响（上一用例已覆盖）
    expect(screen.getAllByLabelText('未读')).toHaveLength(3);
  });
});
