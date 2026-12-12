// 轻社区：空间粉丝/关注计数展示 + 关注 toggle（登录/未登录/自己空间）+ ?tab= 直达不回归
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../components/Toast';
import SpacePage from './SpacePage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

// 可变登录态：null=未登录；uid=7 时模拟查看自己的空间
const authState = vi.hoisted(() => ({
  user: null as null | { id: string; uid: number; nickname: string; role: string },
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    user: authState.user,
    loading: false,
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

const loginMock = vi.hoisted(() => ({ openLogin: vi.fn() }));
vi.mock('../components/LoginModal', () => ({
  useLoginDialog: () => loginMock,
}));

// 互动 hook 用稳定 mock，本文件聚焦关注行为
const interactionsMock = vi.hoisted(() => ({
  likePendingIds: {} as Record<string, boolean>,
  resolveLike: (image: { liked: boolean; likeCount: number }) => ({
    liked: image.liked,
    likeCount: image.likeCount,
  }),
  toggleLike: async () => {},
  handleCommentCountChange: () => {},
  commentCounts: {} as Record<string, number>,
  favoritePendingIds: {} as Record<string, boolean>,
  resolveFavorited: (image: { favorited?: boolean }) => Boolean(image.favorited),
  toggleFavorite: async () => null,
  reset: () => {},
}));
vi.mock('../lib/useGalleryInteractions', () => ({
  useGalleryInteractions: () => interactionsMock,
}));

vi.mock('../components/MasonryGrid', () => ({
  default: ({
    items,
    getId,
    renderItem,
  }: {
    items: { id: string }[];
    getId: (item: { id: string }) => string;
    renderItem: (item: { id: string }) => React.ReactNode;
  }) => (
    <div>
      {items.map((item) => (
        <div key={getId(item)}>{renderItem(item)}</div>
      ))}
    </div>
  ),
}));

vi.mock('../components/GalleryDetailModal', () => ({ default: () => null }));
vi.mock('../components/GroupCard', () => ({
  default: ({ group }: { group: { id: string; name: string } }) => <div>{group.name}</div>,
}));

function spaceResponse(overrides: Record<string, unknown> = {}) {
  return {
    user: {
      uid: 7,
      nickname: '桃桃',
      avatarUrl: null,
      bannerUrl: null,
      bio: '画画的',
      province: null,
      city: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    counts: { groups: 0, sites: 0, gallery: 0 },
    followerCount: 12,
    followingCount: 3,
    isFollowed: false,
    ...overrides,
  };
}

function renderSpace(entry = '/space/7') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <Routes>
          <Route path="/space/:uid" element={<SpacePage />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('SpacePage 关注关系', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    loginMock.openLogin.mockReset();
    authState.user = { id: 'u1', uid: 1, nickname: '小粉', role: 'MEMBER' };
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/users/uid/7') return spaceResponse();
      if (url === '/api/users/uid/7/badges') return { items: [] };
      throw new Error(`unexpected GET ${url}`);
    });
  });

  afterEach(() => {
    authState.user = null;
    vi.restoreAllMocks();
  });

  it('他人空间展示粉丝/关注计数，点击关注后切换为已关注并回读粉丝数', async () => {
    const user = userEvent.setup();
    apiMock.post.mockResolvedValue({ following: true, followerCount: 13 });
    renderSpace();

    await screen.findByText('桃桃');
    // 计数纯展示
    expect(screen.getByText('粉丝')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    // 「关注」同时出现在计数标签与按钮上，至少各一处
    expect(screen.getAllByText('关注').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('3')).toBeTruthy();

    const followButton = screen.getByRole('button', { name: '关注' });
    expect(followButton.getAttribute('aria-pressed')).toBe('false');
    await user.click(followButton);

    expect(apiMock.post).toHaveBeenCalledWith('/api/users/7/follow');
    const toggled = await screen.findByRole('button', { name: '已关注' });
    expect(toggled.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('13')).toBeTruthy();
    expect(await screen.findByText('已关注 桃桃')).toBeTruthy();
  });

  it('已关注状态点击后取消关注并回读粉丝数', async () => {
    const user = userEvent.setup();
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/users/uid/7') return spaceResponse({ isFollowed: true });
      if (url === '/api/users/uid/7/badges') return { items: [] };
      throw new Error(`unexpected GET ${url}`);
    });
    apiMock.post.mockResolvedValue({ following: false, followerCount: 11 });
    renderSpace();

    const followed = await screen.findByRole('button', { name: '已关注' });
    await user.click(followed);

    expect(apiMock.post).toHaveBeenCalledWith('/api/users/7/follow');
    expect(await screen.findByRole('button', { name: '关注' })).toBeTruthy();
    expect(screen.getByText('11')).toBeTruthy();
    expect(await screen.findByText('已取消关注 桃桃')).toBeTruthy();
  });

  it('自己的空间展示计数但不渲染关注按钮', async () => {
    authState.user = { id: 'u7', uid: 7, nickname: '桃桃', role: 'MEMBER' };
    renderSpace();

    await screen.findByText('桃桃');
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '关注' })).toBeNull();
    expect(screen.queryByRole('button', { name: '已关注' })).toBeNull();
  });

  it('未登录点击关注拉起登录弹窗且不发请求', async () => {
    const user = userEvent.setup();
    authState.user = null;
    renderSpace();

    const followButton = await screen.findByRole('button', { name: '关注' });
    await user.click(followButton);

    expect(loginMock.openLogin).toHaveBeenCalledTimes(1);
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('?tab=groups 直达仍按类型请求资源列表（页签机制不回归）', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/users/uid/7') {
        return spaceResponse({ counts: { groups: 2, sites: 0, gallery: 0 } });
      }
      if (url === '/api/users/uid/7/resources?type=GROUP&page=1&pageSize=12') {
        return { items: [{ id: 'g1', name: '粉丝群A' }], total: 2, page: 1, pageSize: 12 };
      }
      throw new Error(`unexpected GET ${url}`);
    });
    renderSpace('/space/7?tab=groups');

    expect(await screen.findByText('粉丝群A')).toBeTruthy();
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/api/users/uid/7/resources?type=GROUP&page=1&pageSize=12',
      ),
    );
  });
});
