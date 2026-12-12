// 个人中心：我的关注（列表/取关/空态）与我的收藏（画廊网格/取消收藏移除/空态）；
// 默认 tab 为通行证资料；旧「点赞与评论」tab（?tab=interactions）重定向到通知中心
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { FollowListResponse, GalleryImage, GalleryListResponse } from '@spaceport/shared';
import { ToastProvider } from '../components/Toast';
import MePage from './MePage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

// 可变登录态：默认已登录，个别用例切换为未登录验证重定向顺序
const authState = vi.hoisted(() => ({
  user: null as { id: string; uid: number; nickname: string; role: string } | null,
  loading: false,
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    user: authState.user,
    loading: authState.loading,
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

// 资料编辑卡与本测试无关，替换为空实现避免额外请求
vi.mock('../components/ProfileEditor', () => ({ default: () => null }));

const interactionsMock = vi.hoisted(() => ({
  likePendingIds: {} as Record<string, boolean>,
  resolveLike: (image: { id: string; liked: boolean; likeCount: number }) => ({
    liked: image.liked,
    likeCount: image.likeCount,
  }),
  toggleLike: async () => {},
  handleCommentCountChange: () => {},
  commentCounts: {} as Record<string, number>,
  favoritePendingIds: {} as Record<string, boolean>,
  resolveFavorited: (image: { favorited?: boolean }) => Boolean(image.favorited),
  toggleFavorite: vi.fn(),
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

// 详情弹窗轻量 mock：暴露收藏 toggle 入口，聚焦模块的移除逻辑
vi.mock('../components/GalleryDetailModal', () => ({
  default: ({
    image,
    onClose,
    onToggleFavorite,
  }: {
    image: { id: string } | null;
    onClose: () => void;
    onToggleFavorite?: (image: { id: string }) => void;
  }) =>
    image ? (
      <div data-testid="detail-modal">
        <span>{image.id}</span>
        <button type="button" onClick={onClose}>
          关闭详情
        </button>
        {onToggleFavorite ? (
          <button type="button" onClick={() => onToggleFavorite(image)}>
            切换收藏
          </button>
        ) : null}
      </div>
    ) : null,
}));

function makeFollowUser(uid: number, nickname: string, bio: string) {
  return { uid, nickname, avatarUrl: null, bio, followedAt: '2026-12-01T08:00:00.000Z' };
}

function followingResponse(items: ReturnType<typeof makeFollowUser>[]): FollowListResponse {
  return { items, total: items.length, page: 1, pageSize: 20 };
}

function makeImage(id: string, title: string): GalleryImage {
  return {
    id,
    imageUrl: `/img/${id}.jpg`,
    title,
    description: '',
    tags: [],
    copyrightConfirmed: true,
    status: 'APPROVED',
    likeCount: 1,
    liked: false,
    favorited: true,
    commentCount: 0,
    isSelf: false,
    uploader: { uid: 7, nickname: '桃桃', avatarUrl: null },
    createdAt: '2026-12-01T08:00:00.000Z',
  } as unknown as GalleryImage;
}

function favoritesResponse(items: GalleryImage[]): GalleryListResponse {
  return { items, total: items.length, page: 1, pageSize: 35, hasMore: false };
}

// 探针：渲染当前 URL 供重定向断言
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderMe(entry = '/me') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <LocationProbe />
        <Routes>
          <Route path="/me" element={<MePage />} />
          <Route path="/notifications" element={<div>通知中心</div>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('MePage 我的关注 / 我的收藏 / 旧互动 tab 重定向', () => {
  beforeEach(() => {
    authState.user = { id: 'u1', uid: 1, nickname: '小粉', role: 'MEMBER' };
    authState.loading = false;
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    interactionsMock.toggleFavorite.mockReset();
    interactionsMock.toggleFavorite.mockResolvedValue(false);
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/users/me/following') {
        return followingResponse([
          makeFollowUser(7, '桃桃', '画画的'),
          makeFollowUser(8, '阿澈', ''),
        ]);
      }
      if (url === '/api/users/me/favorites') {
        return favoritesResponse([makeImage('img-1', '收藏的作品')]);
      }
      throw new Error(`unexpected GET ${url}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('默认 tab 为通行证资料，互动模块入口已移除且不再发 received 请求', async () => {
    renderMe();

    const profileTab = await screen.findByRole('button', { name: /通行证资料/ });
    expect(profileTab.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: /我的关注/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /我的收藏/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /点赞与评论/ })).toBeNull();
    // 默认模块仅渲染 ProfileEditor（已 mock 为空），不产生任何列表请求
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it('旧互动 tab（?tab=interactions 大小写均可）重定向到通知中心，不发任何请求', async () => {
    const view = renderMe('/me?tab=interactions');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/notifications'));
    view.unmount();

    renderMe('/me?tab=INTERACTIONS');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/notifications'));
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it('未登录访问旧互动 tab 也先到通知中心（而非登录页），由其统一引导登录', async () => {
    authState.user = null;
    renderMe('/me?tab=interactions');

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/notifications'));
  });

  it('?tab=following 直达渲染关注列表（昵称/简介/关注时间/空间链接）', async () => {
    renderMe('/me?tab=following');

    expect(await screen.findByText('桃桃')).toBeTruthy();
    expect(screen.getByText('画画的')).toBeTruthy();
    expect(screen.getByText('阿澈')).toBeTruthy();
    expect(screen.getAllByText(/^关注于/)).toHaveLength(2);
    // 头像与昵称各是一个空间链接，href 一致
    const spaceLinks = screen.getAllByRole('link', { name: /桃桃/ });
    expect(spaceLinks.length).toBeGreaterThanOrEqual(1);
    expect(spaceLinks[0].getAttribute('href')).toBe('/space/7');
    expect(apiMock.get).toHaveBeenCalledWith('/api/users/me/following', { page: 1, pageSize: 20 });
  });

  it('取消关注成功后移除该行并提示', async () => {
    const user = userEvent.setup();
    apiMock.post.mockResolvedValue({ following: false, followerCount: 0 });
    renderMe('/me?tab=following');

    await screen.findByText('桃桃');
    await user.click(screen.getAllByRole('button', { name: /取消关注/ })[0]);

    expect(apiMock.post).toHaveBeenCalledWith('/api/users/7/follow');
    await waitFor(() => expect(screen.queryByText('桃桃')).toBeNull());
    expect(screen.getByText('阿澈')).toBeTruthy();
    expect(await screen.findByText('已取消关注 桃桃')).toBeTruthy();
  });

  it('关注列表为空时展示引导去画廊的文案与链接', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/users/me/following') return followingResponse([]);
      throw new Error(`unexpected GET ${url}`);
    });
    renderMe('/me?tab=following');

    expect(await screen.findByText('还没有关注任何创作者')).toBeTruthy();
    expect(screen.getByRole('link', { name: /去画廊找创作者/ }).getAttribute('href')).toBe(
      '/gallery',
    );
    expect(screen.getByRole('link', { name: /看看二创榜单/ }).getAttribute('href')).toBe(
      '/rankings',
    );
  });

  it('?tab=favorites 直达渲染收藏画廊网格与已收藏角标', async () => {
    renderMe('/me?tab=favorites');

    expect(await screen.findByText('收藏的作品')).toBeTruthy();
    expect(screen.getByLabelText('已收藏')).toBeTruthy();
    expect(apiMock.get).toHaveBeenCalledWith('/api/users/me/favorites', { page: 1, pageSize: 35 });
  });

  it('详情弹窗取消收藏后从列表移除，清空后展示空态引导', async () => {
    const user = userEvent.setup();
    renderMe('/me?tab=favorites');

    await screen.findByText('收藏的作品');
    await user.click(screen.getByRole('button', { name: '查看作品「收藏的作品」' }));
    await user.click(await screen.findByRole('button', { name: '切换收藏' }));

    expect(interactionsMock.toggleFavorite).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('还没有收藏作品')).toBeTruthy();
    expect(screen.getByRole('link', { name: /去画廊逛逛/ }).getAttribute('href')).toBe('/gallery');
  });
});
