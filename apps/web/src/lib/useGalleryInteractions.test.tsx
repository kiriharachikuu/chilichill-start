// 收藏 toggle：登录态真实 POST 并以服务端结果覆盖本地态；未登录拉起登录；401 提示并拉起登录
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, screen } from '@testing-library/react';
import type { GalleryImage } from '@spaceport/shared';
import { ToastProvider } from '../components/Toast';
import { useGalleryInteractions } from './useGalleryInteractions';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

// 带 status 的 ApiError：hook 依赖 status===401 分支
vi.mock('./api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

const authState = vi.hoisted(() => ({
  user: null as null | { id: string; nickname: string; role: string },
}));

vi.mock('./auth', () => ({
  useAuth: () => ({ user: authState.user, loading: false }),
}));

const loginMock = vi.hoisted(() => ({ openLogin: vi.fn() }));
vi.mock('../components/LoginModal', () => ({
  useLoginDialog: () => loginMock,
}));

const image = {
  id: 'img-1',
  imageUrl: 'https://cdn.test/img-1.png',
  title: '生日贺图',
  likeCount: 3,
  liked: false,
  favorited: false,
  commentCount: 0,
} as unknown as GalleryImage;

function wrapper({ children }: { children: ReactNode }) {
  return <ToastProvider>{children}</ToastProvider>;
}

describe('useGalleryInteractions 收藏 toggle', () => {
  beforeEach(() => {
    apiMock.post.mockReset();
    loginMock.openLogin.mockReset();
    authState.user = { id: 'u1', nickname: '小粉', role: 'MEMBER' };
  });

  afterEach(() => {
    authState.user = null;
    vi.restoreAllMocks();
  });

  it('登录态 POST 收藏接口，成功后 resolveFavorited 以服务端结果为准', async () => {
    apiMock.post.mockResolvedValue({ favorited: true });
    const { result } = renderHook(() => useGalleryInteractions(), { wrapper });

    expect(result.current.resolveFavorited(image)).toBe(false);
    let outcome: boolean | null = null;
    await act(async () => {
      outcome = await result.current.toggleFavorite(image);
    });

    expect(outcome).toBe(true);
    expect(apiMock.post).toHaveBeenCalledWith('/api/gallery/img-1/favorite');
    expect(result.current.resolveFavorited(image)).toBe(true);
    expect(result.current.favoritePendingIds['img-1']).toBeUndefined();

    // 再次 toggle 取消收藏
    apiMock.post.mockResolvedValue({ favorited: false });
    await act(async () => {
      outcome = await result.current.toggleFavorite(image);
    });
    expect(outcome).toBe(false);
    expect(result.current.resolveFavorited(image)).toBe(false);
  });

  it('未登录不发请求，拉起登录弹窗并返回 null', async () => {
    authState.user = null;
    const { result } = renderHook(() => useGalleryInteractions(), { wrapper });

    let outcome: boolean | null = null;
    await act(async () => {
      outcome = await result.current.toggleFavorite(image);
    });

    expect(outcome).toBeNull();
    expect(loginMock.openLogin).toHaveBeenCalledTimes(1);
    expect(apiMock.post).not.toHaveBeenCalled();
    expect(result.current.resolveFavorited(image)).toBe(false);
  });

  it('401 时提示登录并拉起登录弹窗，返回 null 不覆盖本地态', async () => {
    const { ApiError } = await import('./api');
    apiMock.post.mockRejectedValue(new ApiError(401, '未登录'));
    const { result } = renderHook(() => useGalleryInteractions(), { wrapper });

    let outcome: boolean | null = null;
    await act(async () => {
      outcome = await result.current.toggleFavorite(image);
    });

    expect(outcome).toBeNull();
    expect(loginMock.openLogin).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('登录后即可收藏作品')).toBeTruthy();
    expect(result.current.resolveFavorited(image)).toBe(false);
    expect(result.current.favoritePendingIds['img-1']).toBeUndefined();
  });
});
