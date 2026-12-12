// 首页「本周热门二创」区块：周榜前 6 轻量卡 + 完整榜单入口；无数据/请求失败整块隐藏
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { GalleryRankingItem } from '@spaceport/shared';
import HomePage from './HomePage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({ user: null, loading: false, logout: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('../components/LoginModal', () => ({
  useLoginDialog: () => ({ openLogin: vi.fn() }),
}));

// 站点 meta 与本测试无关：直接用空 meta，避免真实请求
vi.mock('../lib/meta', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/meta')>();
  return { ...actual, loadMeta: () => Promise.resolve(actual.EMPTY_META) };
});

function makeRankItem(rank: number): GalleryRankingItem {
  return {
    rank,
    likeCount: 100 - rank,
    image: {
      id: `img-${rank}`,
      imageUrl: `/img/img-${rank}.jpg`,
      title: `热门作品${rank}`,
      uploader: { uid: 7, nickname: '桃桃', avatarUrl: null },
    },
  } as unknown as GalleryRankingItem;
}

const emptyList = { items: [], total: 0, page: 1, pageSize: 6 };

function renderHome() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <HomePage />
    </MemoryRouter>,
  );
}

function rankingsCalls() {
  return apiMock.get.mock.calls.filter((call) => call[0] === '/api/gallery/rankings');
}

describe('HomePage 本周热门二创', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    // jsdom 未实现媒体播放，stub 掉首屏宣传片的 play()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/groups' || url === '/api/sites' || url === '/api/activities') {
        return emptyList;
      }
      if (url === '/api/gallery/rankings') {
        return {
          period: 'WEEKLY',
          periodKey: '2026-W50',
          generatedAt: '2026-12-12T00:00:00.000Z',
          items: Array.from({ length: 8 }, (_, index) => makeRankItem(index + 1)),
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('周榜有数据时渲染前 6 张轻量卡与完整榜单入口', async () => {
    renderHome();

    expect(await screen.findByText('本周热门二创')).toBeTruthy();
    expect(rankingsCalls()[0][1]).toEqual({ period: 'weekly' });
    expect(screen.getByRole('link', { name: /查看完整榜单/ }).getAttribute('href')).toBe(
      '/rankings',
    );

    await screen.findByText('热门作品1');
    expect(screen.getByText('热门作品6')).toBeTruthy();
    expect(screen.queryByText('热门作品7')).toBeNull();
    const focusLinks = screen
      .getAllByRole('link')
      .filter((link) => (link.getAttribute('href') ?? '').startsWith('/gallery?focus='));
    expect(focusLinks).toHaveLength(6);
    expect(screen.getByText('99')).toBeTruthy();
    expect(screen.getAllByText('桃桃')).toHaveLength(6);
  });

  it('周榜无数据时整块隐藏', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/gallery/rankings') {
        return { period: 'WEEKLY', periodKey: '2026-W50', generatedAt: null, items: [] };
      }
      return emptyList;
    });
    renderHome();

    await waitFor(() => expect(rankingsCalls()).toHaveLength(1));
    expect(screen.queryByText('本周热门二创')).toBeNull();
    expect(screen.queryByRole('link', { name: /查看完整榜单/ })).toBeNull();
  });

  it('周榜请求失败时整块隐藏且不影响页面其余内容', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/gallery/rankings') throw new Error('boom');
      return emptyList;
    });
    renderHome();

    await waitFor(() => expect(rankingsCalls()).toHaveLength(1));
    expect(screen.queryByText('本周热门二创')).toBeNull();
    // 首页统计区仍正常渲染
    expect(screen.getByText('已收录群舱')).toBeTruthy();
  });
});
