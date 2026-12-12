// T1.6 用例⑮：画廊筛选栏交互 —— 输入/切换更新 URL query 与请求参数（mock api 层）
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { GalleryImage, GalleryListResponse } from '@spaceport/shared';
import { ToastProvider } from '../components/Toast';
import GalleryPage from './GalleryPage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

// 交互 hook 返回稳定引用，避免 fetchPage 依赖抖动导致重复请求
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

// 弹窗与瀑布流依赖 ResizeObserver / 登录态，这里替换为轻量渲染
// 详情弹窗 mock 保留 image/onClose 契约，供 focus 定位用例断言打开与关闭
vi.mock('../components/GalleryDetailModal', () => ({
  default: ({ image, onClose }: { image: { id: string } | null; onClose: () => void }) =>
    image ? (
      <div data-testid="detail-modal">
        <span>{image.id}</span>
        <button type="button" onClick={onClose}>
          关闭详情
        </button>
      </div>
    ) : null,
}));
vi.mock('../components/MasonryGrid', () => ({
  default: ({
    items,
    getId,
    renderItem,
  }: {
    items: unknown[];
    getId: (item: never, index: number) => string;
    renderItem: (item: never, index: number) => ReactNode;
  }) => (
    <div>
      {items.map((item, index) => (
        <div key={getId(item as never, index)}>{renderItem(item as never, index)}</div>
      ))}
    </div>
  ),
}));

function makeImage(overrides: Partial<GalleryImage> & { id: string }): GalleryImage {
  return {
    imageUrl: `https://cdn.test/${overrides.id}.png`,
    title: `作品 ${overrides.id}`,
    mediaType: 'PAINTING',
    imageWidth: 800,
    imageHeight: 1000,
    description: null,
    tags: [],
    likeCount: 3,
    liked: false,
    commentCount: 1,
    published: true,
    createdAt: '2026-01-01T00:00:00Z',
    uploader: null,
    ...overrides,
  } as GalleryImage;
}

const galleryResponse: GalleryListResponse = {
  items: [
    makeImage({ id: 'img-1', title: '生日贺图', tags: ['贺图', '生日'] }),
    makeImage({ id: 'img-2', title: '现场摄影', mediaType: 'PHOTOGRAPHY', tags: ['贺图'] }),
  ],
  total: 2,
  page: 1,
  pageSize: 35,
  hasMore: false,
};

// 探针：把当前 URL query 渲染出来供断言
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-search">{location.search}</div>;
}

function currentParams(): URLSearchParams {
  return new URLSearchParams(screen.getByTestId('location-search').textContent ?? '');
}

function galleryCalls(): Array<Record<string, unknown>> {
  return apiMock.get.mock.calls
    .filter((call) => call[0] === '/api/gallery')
    .map((call) => call[1] as Record<string, unknown>);
}

function lastGalleryQuery(): Record<string, unknown> {
  const calls = galleryCalls();
  return calls[calls.length - 1];
}

function renderPage(initialEntry = '/gallery') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <LocationProbe />
        <GalleryPage />
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('GalleryPage 筛选栏', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/gallery' ? Promise.resolve(galleryResponse) : Promise.reject(new Error(`未预期的请求 ${url}`)),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('关键词输入防抖后写入 URL q 并携带请求参数', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('生日贺图');

    await user.type(screen.getByPlaceholderText('搜索作品标题或简介…'), '生日');

    await waitFor(() => expect(currentParams().get('q')).toBe('生日'));
    await waitFor(() => expect(lastGalleryQuery().q).toBe('生日'));
    expect(lastGalleryQuery().page).toBe(1);
  });

  it('类型与排序切换写入 URL 与请求参数，并重置页码', async () => {
    const user = userEvent.setup();
    renderPage('/gallery?page=2');
    await screen.findByText('生日贺图');

    await user.click(screen.getByRole('button', { name: '绘画' }));
    await waitFor(() => expect(currentParams().get('mediaType')).toBe('PAINTING'));
    // 筛选变化重置 page=1（URL 中删除 page 参数）
    expect(currentParams().get('page')).toBeNull();
    await waitFor(() => expect(lastGalleryQuery().mediaType).toBe('PAINTING'));

    await user.click(screen.getByRole('button', { name: '最热' }));
    await waitFor(() => expect(currentParams().get('sort')).toBe('hot'));
    await waitFor(() => expect(lastGalleryQuery().sort).toBe('hot'));

    // 切回最新：URL 删除 sort，请求回退默认 latest（不传 sort）
    await user.click(screen.getByRole('button', { name: '最新' }));
    await waitFor(() => expect(currentParams().get('sort')).toBeNull());
    await waitFor(() => expect(lastGalleryQuery().sort).toBeUndefined());
  });

  it('标签 chip 点击筛选、再次点击取消', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('生日贺图');

    // chips 来源于已加载作品 tags 的词频聚合：贺图出现 2 次排最前
    // 用开头锚定匹配 chip 名称，避免命中卡片「查看作品「生日贺图」」按钮
    const chip = screen.getByRole('button', { name: /^贺图/ });
    await user.click(chip);
    await waitFor(() => expect(currentParams().get('tag')).toBe('贺图'));
    await waitFor(() => expect(lastGalleryQuery().tag).toBe('贺图'));

    await user.click(screen.getByRole('button', { name: /^贺图/ }));
    await waitFor(() => expect(currentParams().get('tag')).toBeNull());
    await waitFor(() => expect(lastGalleryQuery().tag).toBeUndefined());
  });

  it('从 URL query 初始化筛选状态并携带请求参数', async () => {
    renderPage('/gallery?q=%E8%B4%BA%E5%9B%BE&tag=%E7%94%9F%E6%97%A5&mediaType=PHOTOGRAPHY&sort=hot');
    await screen.findByText('生日贺图');

    expect(screen.getByPlaceholderText('搜索作品标题或简介…')).toHaveValue('贺图');
    const query = galleryCalls()[0];
    expect(query).toMatchObject({ q: '贺图', tag: '生日', mediaType: 'PHOTOGRAPHY', sort: 'hot', page: 1 });
  });
});

// T2.5 通知跳转定位：?focus=<imageId> 直达作品详情弹窗
describe('GalleryPage focus 定位', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/api/gallery') return Promise.resolve(galleryResponse);
      if (url === '/api/gallery/img-1') {
        return Promise.resolve({ item: makeImage({ id: 'img-1', title: '生日贺图' }) });
      }
      return Promise.reject(new Error(`未预期的请求 ${url}`));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('挂载时按 focus 参数拉取作品并打开详情弹窗', async () => {
    renderPage('/gallery?focus=img-1');
    const modal = await screen.findByTestId('detail-modal');
    expect(modal).toHaveTextContent('img-1');
    expect(apiMock.get).toHaveBeenCalledWith('/api/gallery/img-1');
    // 弹窗打开期间保留 focus 参数，URL 可分享直达
    expect(currentParams().get('focus')).toBe('img-1');
  });

  it('关闭详情弹窗时清掉 focus 参数', async () => {
    const user = userEvent.setup();
    renderPage('/gallery?focus=img-1');
    await screen.findByTestId('detail-modal');

    await user.click(screen.getByRole('button', { name: '关闭详情' }));

    expect(screen.queryByTestId('detail-modal')).toBeNull();
    await waitFor(() => expect(currentParams().get('focus')).toBeNull());
  });

  it('作品不存在时提示并清掉 focus 参数', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/gallery'
        ? Promise.resolve(galleryResponse)
        : Promise.reject(new Error('not found')),
    );
    renderPage('/gallery?focus=img-missing');

    expect(await screen.findByText('作品不存在或已下架')).toBeInTheDocument();
    await waitFor(() => expect(currentParams().get('focus')).toBeNull());
    expect(screen.queryByTestId('detail-modal')).toBeNull();
  });
});