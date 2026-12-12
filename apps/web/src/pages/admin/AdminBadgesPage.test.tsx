// 勋章管理表单联动：行为类显示达标阈值必填输入，非行为类隐藏且不提交 conditionValue（与后端 schema 口径一致）
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminBadgeView } from '@spaceport/shared';
import { ToastProvider } from '../../components/Toast';
import AdminBadgesPage from './AdminBadgesPage';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('../../lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {},
}));

const behaviorBadge: AdminBadgeView = {
  id: 'b1',
  key: 'likes-10',
  name: '获赞达人',
  description: '累计获赞 10',
  icon: '🏅',
  conditionType: 'LIKES_RECEIVED',
  conditionValue: 10,
  enabled: true,
  sortOrder: 0,
  grantCount: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const externalBadge: AdminBadgeView = {
  id: 'b2',
  key: 'event-2026',
  name: '活动纪念',
  description: '外部发放',
  icon: '🎁',
  conditionType: 'EXTERNAL',
  enabled: true,
  sortOrder: 1,
  grantCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function renderPage() {
  return render(
    <ToastProvider>
      <AdminBadgesPage />
    </ToastProvider>,
  );
}

function submitEditor(buttonName: '创建勋章' | '保存修改') {
  const button = screen.getByRole('button', { name: buttonName });
  const form = button.closest('form');
  if (!form) throw new Error('editor form not found');
  fireEvent.submit(form);
}

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText('获赞达人');
  await user.click(screen.getByRole('button', { name: '新建勋章' }));
  return screen.getByRole('combobox');
}

describe('AdminBadgesPage conditionValue 表单联动', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.patch.mockReset();
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/api/admin/badges') return { items: [behaviorBadge, externalBadge] };
      throw new Error(`unexpected GET ${url}`);
    });
    apiMock.post.mockResolvedValue({ item: behaviorBadge });
    apiMock.patch.mockResolvedValue({ item: behaviorBadge });
  });

  it('行为类条件显示达标阈值输入，切回非行为类隐藏', async () => {
    const user = userEvent.setup();
    renderPage();
    const select = await openCreate(user);

    // 默认 EXTERNAL：不显示阈值输入
    expect(screen.queryByPlaceholderText('如 10')).toBeNull();

    await user.selectOptions(select, 'SUBMISSION_COUNT');
    const threshold = screen.getByPlaceholderText('如 10');
    expect(threshold).toBeTruthy();
    expect((threshold as HTMLInputElement).type).toBe('number');
    expect((threshold as HTMLInputElement).required).toBe(true);

    await user.selectOptions(select, 'EXTERNAL');
    expect(screen.queryByPlaceholderText('如 10')).toBeNull();
  });

  it('行为类缺阈值提交被 schema 拦截，不发创建请求', async () => {
    const user = userEvent.setup();
    renderPage();
    const select = await openCreate(user);

    await user.type(screen.getByPlaceholderText('如 welcome / event-2026'), 'likes-10');
    await user.type(screen.getByPlaceholderText('如 欢迎加入'), '获赞达人');
    await user.selectOptions(select, 'LIKES_RECEIVED');
    submitEditor('创建勋章');

    expect(await screen.findByText('达标阈值需为正整数')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('行为类填写阈值后创建请求携带正整数 conditionValue', async () => {
    const user = userEvent.setup();
    renderPage();
    const select = await openCreate(user);

    await user.type(screen.getByPlaceholderText('如 welcome / event-2026'), 'likes-10');
    await user.type(screen.getByPlaceholderText('如 欢迎加入'), '获赞达人');
    await user.selectOptions(select, 'LIKES_RECEIVED');
    await user.type(screen.getByPlaceholderText('如 10'), '10');
    submitEditor('创建勋章');

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith(
        '/api/admin/badges',
        expect.objectContaining({
          key: 'likes-10',
          name: '获赞达人',
          conditionType: 'LIKES_RECEIVED',
          conditionValue: 10,
        }),
      ),
    );
    expect(await screen.findByText('勋章已创建')).toBeTruthy();
  });

  it('非行为类创建不提交 conditionValue 字段', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);

    await user.type(screen.getByPlaceholderText('如 welcome / event-2026'), 'event-x');
    await user.type(screen.getByPlaceholderText('如 欢迎加入'), '活动纪念');
    submitEditor('创建勋章');

    await waitFor(() => expect(apiMock.post).toHaveBeenCalledTimes(1));
    expect(apiMock.post.mock.calls[0][0]).toBe('/api/admin/badges');
    // zod 输出保留 undefined 键，序列化后不会发送该字段
    expect(apiMock.post.mock.calls[0][1].conditionValue).toBeUndefined();
  });

  it('编辑行为类勋章回显阈值并随 PATCH 提交', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('获赞达人');

    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]);
    expect((screen.getByPlaceholderText('如 10') as HTMLInputElement).value).toBe('10');
    submitEditor('保存修改');

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/api/admin/badges/b1',
        expect.objectContaining({ conditionType: 'LIKES_RECEIVED', conditionValue: 10 }),
      ),
    );
    expect(await screen.findByText('勋章已更新')).toBeTruthy();
  });

  it('编辑非行为类勋章不显示阈值输入且 PATCH 不带 conditionValue', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('获赞达人');

    await user.click(screen.getAllByRole('button', { name: '编辑' })[1]);
    expect(screen.queryByPlaceholderText('如 10')).toBeNull();
    submitEditor('保存修改');

    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledTimes(1));
    expect(apiMock.patch.mock.calls[0][0]).toBe('/api/admin/badges/b2');
    expect(apiMock.patch.mock.calls[0][1].conditionValue).toBeUndefined();
  });
});
