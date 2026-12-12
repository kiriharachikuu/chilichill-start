// 二创榜单：周榜/月榜切换（URL ?period= 可分享）/ 名次与周期获赞渲染 / 空态说明每日更新
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { GalleryRankingItem, GalleryRankingResponse } from '@spaceport/shared';
import RankingsPage from './RankingsPage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function makeRankItem(rank: number, id: string, title: string, likeCount: number): GalleryRankingItem {
  return {
    rank,
    likeCount,
    image: {
      id,
      imageUrl: `/img/${id}.jpg`,
      title,
      uploader: { uid: 7, nickname: '桃桃', avatarUrl: null },
    },
  } as unknown as GalleryRankingItem;
}

const weeklyResponse: GalleryRankingResponse = {
  period: 'WEEKLY',
  periodKey: '2026-W50',
  generatedAt: '2026-12-12T00:00:00.000Z',
  items: [
    makeRankItem(1, 'img-1', '周榜冠军作', 120),
    makeRankItem(2, 'img-2', '周榜亚军作', 90),
    makeRankItem(3, 'img-3', '周榜季军作', 60),
    makeRankItem(4, 'img-4', '周榜第四作', 30),
  ],
};

const monthlyResponse: GalleryRankingResponse = {
  period: 'MONTHLY',
  periodKey: '2026-12',
  generatedAt: '2026-12-12T00:00:00.000Z',
  items: [makeRankItem(1, 'img-m1', '月榜冠军作', 500)],
};

function renderRankings(entry = '/rankings') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <LocationProbe />
      <RankingsPage />
    </MemoryRouter>,
  );
}

function rankingCalls() {
  return apiMock.get.mock.calls.filter((call) => call[0] === '/api/gallery/rankings');
}

describe('RankingsPage 二创榜单', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.get.mockImplementation(async (url: string, params?: { period?: string }) => {
      if (url === '/api/gallery/rankings') {
        return params?.period === 'monthly' ? monthlyResponse : weeklyResponse;
      }
      throw new Error(`unexpected GET ${url}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('默认请求周榜并渲染名次、周期获赞、作者空间与作品聚焦链接', async () => {
    renderRankings();

    expect(await screen.findByText('周榜冠军作')).toBeTruthy();
    expect(rankingCalls()[0][1]).toEqual({ period: 'weekly' });
    expect(screen.getByLabelText('第 1 名')).toBeTruthy();
    expect(screen.getByLabelText('第 4 名')).toBeTruthy();
    expect(screen.getAllByText('本周获赞')).toHaveLength(4);
    expect(screen.getByText('120')).toBeTruthy();
    // 作者链接指向空间，标题/缩略图链接聚焦画廊详情
    expect(screen.getAllByRole('link', { name: /@桃桃/ })[0].getAttribute('href')).toBe('/space/7');
    // 标题链接与缩略图链接（aria-label）均聚焦画廊详情
    expect(screen.getByRole('link', { name: '周榜冠军作' }).getAttribute('href')).toBe(
      '/gallery?focus=img-1',
    );
    expect(
      screen.getByRole('link', { name: '查看作品「周榜冠军作」' }).getAttribute('href'),
    ).toBe('/gallery?focus=img-1');
  });

  it('切换月榜写入 URL ?period=monthly 并按月参数请求，切回周榜移除参数', async () => {
    const user = userEvent.setup();
    renderRankings();

    await screen.findByText('周榜冠军作');
    await user.click(screen.getByRole('button', { name: '月榜' }));

    expect(await screen.findByText('月榜冠军作')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/rankings?period=monthly');
    expect(rankingCalls()[rankingCalls().length - 1][1]).toEqual({ period: 'monthly' });
    expect(screen.getByText('本月获赞')).toBeTruthy();
    expect(screen.getByRole('button', { name: '月榜' }).getAttribute('aria-pressed')).toBe('true');

    await user.click(screen.getByRole('button', { name: '周榜' }));
    await screen.findByText('周榜冠军作');
    expect(screen.getByTestId('location').textContent).toBe('/rankings');
  });

  it('?period=monthly 直达直接请求月榜（可分享链接）', async () => {
    renderRankings('/rankings?period=monthly');

    expect(await screen.findByText('月榜冠军作')).toBeTruthy();
    expect(rankingCalls()[0][1]).toEqual({ period: 'monthly' });
    expect(screen.getByRole('button', { name: '月榜' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('无榜单快照时展示空态并说明每日更新', async () => {
    apiMock.get.mockResolvedValue({
      period: 'WEEKLY',
      periodKey: '2026-W50',
      generatedAt: null,
      items: [],
    });
    renderRankings();

    expect(await screen.findByText('本期榜单还没有数据')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByText(/榜单每日更新/).length).toBeGreaterThanOrEqual(1),
    );
  });
});
