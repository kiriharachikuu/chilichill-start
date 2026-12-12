// T1.6 用例⑯：SearchPage 分域渲染与空态（mock /api/search 响应）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { SearchResponse } from '@spaceport/shared';
import { ToastProvider } from '../components/Toast';
import SearchPage from './SearchPage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

// 交互 hook 返回稳定引用；详情弹窗替换为空渲染（依赖登录态与评论区）
const interactionsMock = vi.hoisted(() => ({
  likePendingIds: {} as Record<string, boolean>,
  resolveLike: (image: { liked: boolean; likeCount: number }) => ({
    liked: image.liked,
    likeCount: image.likeCount,
  }),
  toggleLike: async () => {},
  handleCommentCountChange: () => {},
  commentCounts: {} as Record<string, number>,
  reset: () => {},
}));

vi.mock('../lib/useGalleryInteractions', () => ({
  useGalleryInteractions: () => interactionsMock,
}));
vi.mock('../components/GalleryDetailModal', () => ({ default: () => null }));

const searchResponse: SearchResponse = {
  query: 'chili',
  domains: {
    groups: {
      total: 1,
      items: [
        { id: 'g-1', name: 'ChiliChill 粉丝群', groupNumber: '123456', regionCode: 'SOUTH', coverUrl: null },
      ],
    },
    sites: {
      total: 1,
      items: [{ id: 's-1', title: '粉丝工具站', url: 'https://fans.example.com', coverUrl: null }],
    },
    gallery: {
      total: 1,
      items: [{ id: 'img-1', title: '生日贺图', imageUrl: 'https://cdn.test/img-1.png', likeCount: 5 }],
    },
    activities: {
      total: 1,
      items: [
        {
          id: 'a-1',
          title: '周年庆活动',
          coverUrl: null,
          description: '一起庆祝',
          linkUrl: null,
        },
      ],
    },
  },
};

const emptyResponse: SearchResponse = {
  query: 'chili',
  domains: {
    groups: { total: 0, items: [] },
    sites: { total: 0, items: [] },
    gallery: { total: 0, items: [] },
    activities: { total: 0, items: [] },
  },
};

function renderPage(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <SearchPage />
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('SearchPage', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('按域分组渲染结果，并携带正确的「查看全部」链接', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/search' ? Promise.resolve(searchResponse) : Promise.reject(new Error(`未预期的请求 ${url}`)),
    );
    renderPage('/search?q=chili');

    // 四域标题与命中条目
    expect(await screen.findByText('ChiliChill 粉丝群')).toBeInTheDocument();
    expect(screen.getByText('粉丝工具站')).toBeInTheDocument();
    expect(screen.getByText('生日贺图')).toBeInTheDocument();
    expect(screen.getByText('周年庆活动')).toBeInTheDocument();
    // 开头锚定区块标题，避免命中卡片标题（如「周年庆活动」）
    expect(screen.getByRole('heading', { name: /^群舱/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^站点/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^画廊/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^活动/ })).toBeInTheDocument();

    // 请求参数：q + limit
    expect(apiMock.get).toHaveBeenCalledWith('/api/search', { q: 'chili', limit: 6 });

    // 查看全部：群/站/画廊带 q；活动列表后端不支持 q，只跳列表页
    const moreHrefs = screen
      .getAllByRole('link', { name: /查看全部/ })
      .map((link) => link.getAttribute('href'));
    expect(moreHrefs).toEqual(['/groups?q=chili', '/sites?q=chili', '/gallery?q=chili', '/activities']);
  });

  it('画廊结果点击后拉取完整作品数据（用于详情弹窗）', async () => {
    const user = userEvent.setup();
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/api/search') return Promise.resolve(searchResponse);
      if (url === '/api/gallery/img-1') {
        return Promise.resolve({ item: { id: 'img-1', title: '生日贺图' } });
      }
      return Promise.reject(new Error(`未预期的请求 ${url}`));
    });
    renderPage('/search?q=chili');

    await user.click(await screen.findByRole('button', { name: '查看作品「生日贺图」' }));
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/api/gallery/img-1'));
  });

  it('四域全空时展示投稿引导空态', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/search' ? Promise.resolve(emptyResponse) : Promise.reject(new Error(`未预期的请求 ${url}`)),
    );
    renderPage('/search?q=chili');

    expect(await screen.findByText('没有找到与「chili」相关的内容')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '去投稿' })).toHaveAttribute('href', '/submit');
  });

  it('q 为空时展示输入引导态且不发起请求', async () => {
    renderPage('/search');

    expect(await screen.findByText('输入关键词开始搜索')).toBeInTheDocument();
    expect(apiMock.get).not.toHaveBeenCalled();
  });
});