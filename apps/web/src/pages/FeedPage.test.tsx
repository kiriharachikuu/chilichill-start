// 关注动态：登录守卫 / feed 请求与渲染 / 两类空态区分（未关注任何人 vs 关注的人暂无作品）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { GalleryImage, GalleryListResponse } from '@spaceport/shared';
import { ToastProvider } from '../components/Toast';
import FeedPage from './FeedPage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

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
  toggleFavorite: async () => null,
  reset: () => {},
}));
vi.mock('../lib/useGalleryInteractions', () => ({
  useGalleryInteractions: () => interactionsMock,
}));

// 骨架屏用 number[] 占位且 getId 依赖 index，mock 需透传 index
vi.mock('../components/MasonryGrid', () => ({
  default: ({
    items,
    getId,
    renderItem,
  }: {
    items: unknown[];
    getId: (item: any, index: number) => string;
    renderItem: (item: any, index: number) => React.ReactNode;
  }) => (
    <div>
      {items.map((item, index) => (
        <div key={getId(item, index)}>{renderItem(item, index)}</div>
      ))}
    </div>
  ),
}));

vi.mock('../components/GalleryDetailModal', () => ({ default: () => null }));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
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
    likeCount: 2,
    liked: false,
    commentCount: 0,
    isSelf: false,
    uploader: { uid: 7, nickname: '桃桃', avatarUrl: null },
    createdAt: '2026-12-01T08:00:00.000Z',
  } as unknown as GalleryImage;
}

function feedResponse(items: GalleryImage[]): GalleryListResponse {
  return { items, total: items.length, page: 1, pageSize: 35, hasMore: false };
}

function renderFeed() {
  return render(
    <MemoryRouter initialEntries={['/feed']}>
      <ToastProvider>
        <LocationProbe />
        <FeedPage />
      </ToastProvider>
    </MemoryRouter>,
  );
}

function feedCalls() {
  return apiMock.get.mock.calls.filter((call) => call[0] === '/api/gallery/feed');
}

describe('FeedPage 关注动态', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    authState.user = { id: 'u1', uid: 1, nickname: '小粉', role: 'MEMBER' };
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/gallery/feed') {
        return feedResponse([makeImage('img-1', '关注者的新作'), makeImage('img-2', '第二幅')]);
      }
      if (url === '/api/users/me/following') {
        return { items: [], total: 0, page: 1, pageSize: 1, hasMore: false };
      }
      throw new Error(`unexpected GET ${url}`);
    });
  });

  afterEach(() => {
    authState.user = null;
    vi.restoreAllMocks();
  });

  it('登录态按分页参数请求 feed 并渲染作品卡片', async () => {
    renderFeed();

    expect(await screen.findByText('关注者的新作')).toBeTruthy();
    expect(screen.getByText('第二幅')).toBeTruthy();
    expect(feedCalls()).toHaveLength(1);
    expect(apiMock.get).toHaveBeenCalledWith('/api/gallery/feed', { page: 1, pageSize: 35 });
  });

  it('feed 为空且未关注任何人时展示关注引导', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/gallery/feed') return feedResponse([]);
      if (url === '/api/users/me/following') {
        return { items: [], total: 0, page: 1, pageSize: 1, hasMore: false };
      }
      throw new Error(`unexpected GET ${url}`);
    });
    renderFeed();

    expect(await screen.findByText('还没有关注任何创作者')).toBeTruthy();
    expect(screen.getByRole('link', { name: /去画廊找创作者/ }).getAttribute('href')).toBe(
      '/gallery',
    );
    expect(apiMock.get).toHaveBeenCalledWith('/api/users/me/following', { page: 1, pageSize: 1 });
  });

  it('feed 为空但已有关注时提示关注的创作者暂无作品', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/gallery/feed') return feedResponse([]);
      if (url === '/api/users/me/following') {
        return { items: [], total: 2, page: 1, pageSize: 1, hasMore: true };
      }
      throw new Error(`unexpected GET ${url}`);
    });
    renderFeed();

    expect(await screen.findByText('关注的创作者还没有发布作品')).toBeTruthy();
  });

  it('未登录重定向到登录页并携带 next 参数，不请求 feed', async () => {
    authState.user = null;
    renderFeed();

    expect(await screen.findByTestId('location')).toHaveTextContent('/login?next=%2Ffeed');
    expect(feedCalls()).toHaveLength(0);
  });
});
