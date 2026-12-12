// T2.6 楼中楼：回复缩进渲染 / 截断提示 / 回复提交带 parentId / 删除顶层级联移除回复（mock api）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { GalleryCommentItem, GalleryImage } from '@spaceport/shared';
import { ToastProvider } from './Toast';
import GalleryDetailModal from './GalleryDetailModal';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'u1', nickname: '小粉', role: 'MEMBER' },
    loading: false,
  }),
  isUserMuted: () => false,
}));

vi.mock('./LoginModal', () => ({
  useLoginDialog: () => ({ openLogin: vi.fn() }),
}));

const image = {
  id: 'img-1',
  imageUrl: 'https://cdn.test/img-1.png',
  title: '生日贺图',
  mediaType: 'PAINTING',
  imageWidth: 800,
  imageHeight: 1000,
  description: null,
  tags: [],
  likeCount: 3,
  liked: false,
  commentCount: 4,
  published: true,
  createdAt: '2026-01-01T00:00:00Z',
  uploader: null,
} as GalleryImage;

function makeComment(overrides: Partial<GalleryCommentItem> & { id: string }): GalleryCommentItem {
  return {
    content: `评论 ${overrides.id}`,
    createdAt: '2026-12-01T10:00:00Z',
    userId: 'u2',
    user: { uid: 2, nickname: '桃桃', avatarUrl: null },
    parentId: null,
    ...overrides,
  } as GalleryCommentItem;
}

// c1：他人顶层评论 + 一条我的回复；c2：我的顶层评论，回复总数 60（截断场景）
const topComment = makeComment({
  id: 'c1',
  content: '构图太棒了',
  replies: [
    makeComment({
      id: 'r1',
      parentId: 'c1',
      userId: 'u1',
      content: '谢谢支持',
      user: { uid: 1, nickname: '小粉', avatarUrl: null },
    }),
  ],
  replyCount: 1,
});

const myComment = makeComment({
  id: 'c2',
  userId: 'u1',
  content: '我自己的一条长评',
  user: { uid: 1, nickname: '小粉', avatarUrl: null },
  replies: [makeComment({ id: 'r2', parentId: 'c2', content: '回复你的长评' })],
  replyCount: 60,
});

const commentsResponse = {
  items: [topComment, myComment],
  total: 2,
  page: 1,
  pageSize: 10,
  hasMore: false,
};

const newReply = makeComment({
  id: 'r-new',
  parentId: 'c1',
  userId: 'u1',
  content: '活动现场见！',
  user: { uid: 1, nickname: '小粉', avatarUrl: null },
});

function renderModal() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <GalleryDetailModal
          image={image}
          likePending={false}
          onClose={vi.fn()}
          onToggleLike={vi.fn()}
          onCommentCountChange={vi.fn()}
        />
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('GalleryDetailModal 楼中楼', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.delete.mockReset();
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/gallery/img-1/comments'
        ? Promise.resolve(commentsResponse)
        : Promise.reject(new Error(`未预期的请求 ${url}`)),
    );
    apiMock.post.mockResolvedValue({ item: newReply, commentCount: 5 });
    apiMock.delete.mockResolvedValue({ commentCount: 0 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('顶层评论下缩进渲染回复，超过 50 条显示截断提示，回复无回复按钮', async () => {
    renderModal();
    await screen.findByText('构图太棒了');

    expect(screen.getByText('谢谢支持')).toBeInTheDocument();
    expect(screen.getByText('回复你的长评')).toBeInTheDocument();
    expect(screen.getByText('共 60 条回复，仅展示前 50 条')).toBeInTheDocument();
    // 回复按钮只出现在两条顶层评论上，回复本身不可再回复
    expect(screen.getAllByRole('button', { name: '回复' })).toHaveLength(2);
  });

  it('回复提交带 parentId，成功后追加回复并更新评论总数', async () => {
    const user = userEvent.setup();
    renderModal();
    await screen.findByText('构图太棒了');

    await user.click(screen.getAllByRole('button', { name: '回复' })[0]);
    expect(screen.getByText('回复 @桃桃')).toBeInTheDocument();

    await user.type(screen.getByLabelText('回复内容'), '活动现场见！');
    await user.click(screen.getByRole('button', { name: '发布回复' }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/api/gallery/img-1/comments', {
        content: '活动现场见！',
        parentId: 'c1',
      }),
    );
    // 新回复追加渲染，回复框收起，头部评论总数更新为接口返回值（含回复）
    expect(await screen.findByText('活动现场见！')).toBeInTheDocument();
    expect(screen.queryByLabelText('回复内容')).toBeNull();
    expect(screen.getByText('5')).toBeInTheDocument();
  });

  it('取消回复收起输入框且不发起请求', async () => {
    const user = userEvent.setup();
    renderModal();
    await screen.findByText('构图太棒了');

    await user.click(screen.getAllByRole('button', { name: '回复' })[0]);
    await user.type(screen.getByLabelText('回复内容'), '先不发了');
    await user.click(screen.getByRole('button', { name: '取消' }));

    expect(screen.queryByLabelText('回复内容')).toBeNull();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('删除自己的顶层评论后其回复一并移除', async () => {
    const user = userEvent.setup();
    renderModal();
    await screen.findByText('我自己的一条长评');

    // 删除按钮：r1（我的回复）与 c2（我的顶层评论）；点最后一个即 c2
    const deleteButtons = screen.getAllByRole('button', { name: '删除' });
    await user.click(deleteButtons[deleteButtons.length - 1]);

    // 二次确认提示级联删除，确认后调用删除接口
    expect(screen.getByText('删除后不可恢复，其下的回复也会一并删除。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '删除评论' }));

    await waitFor(() =>
      expect(apiMock.delete).toHaveBeenCalledWith('/api/gallery/comments/c2'),
    );
    await waitFor(() => expect(screen.queryByText('我自己的一条长评')).toBeNull());
    expect(screen.queryByText('回复你的长评')).toBeNull();
    // 其他顶层评论与其回复不受影响
    expect(screen.getByText('构图太棒了')).toBeInTheDocument();
    expect(screen.getByText('谢谢支持')).toBeInTheDocument();
  });
});

describe('GalleryDetailModal 收藏按钮', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.delete.mockReset();
    apiMock.get.mockImplementation((url: string) =>
      url === '/api/gallery/img-1/comments'
        ? Promise.resolve({ items: [], total: 0, page: 1, pageSize: 10, hasMore: false })
        : Promise.reject(new Error(`未预期的请求 ${url}`)),
    );
  });

  function renderWithFavorite(props: {
    favorited?: boolean;
    favoritePending?: boolean;
    onToggleFavorite?: (image: GalleryImage) => void;
  }) {
    return render(
      <MemoryRouter>
        <ToastProvider>
          <GalleryDetailModal
            image={image}
            likePending={false}
            onClose={vi.fn()}
            onToggleLike={vi.fn()}
            onCommentCountChange={vi.fn()}
            {...props}
          />
        </ToastProvider>
      </MemoryRouter>,
    );
  }

  it('未收藏时渲染收藏按钮，点击回调收到当前作品', async () => {
    const user = userEvent.setup();
    const onToggleFavorite = vi.fn();
    renderWithFavorite({ favorited: false, onToggleFavorite });

    const button = await screen.findByRole('button', { name: '收藏' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    await user.click(button);

    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
    expect(onToggleFavorite.mock.calls[0][0]).toEqual(expect.objectContaining({ id: 'img-1' }));
  });

  it('已收藏时高亮为已收藏并可再次点击取消', async () => {
    const user = userEvent.setup();
    const onToggleFavorite = vi.fn();
    renderWithFavorite({ favorited: true, onToggleFavorite });

    const button = await screen.findByRole('button', { name: '取消收藏' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('已收藏')).toBeTruthy();
    await user.click(button);
    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
  });

  it('请求中禁用收藏按钮；未传 handler 时不渲染收藏入口', async () => {
    const onToggleFavorite = vi.fn();
    const view = renderWithFavorite({ favorited: false, favoritePending: true, onToggleFavorite });

    const button = await screen.findByRole('button', { name: '收藏' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(onToggleFavorite).not.toHaveBeenCalled();

    view.unmount();
    renderWithFavorite({});
    await screen.findByAltText('生日贺图');
    expect(screen.queryByRole('button', { name: '收藏' })).toBeNull();
    expect(screen.queryByRole('button', { name: '取消收藏' })).toBeNull();
  });
});
