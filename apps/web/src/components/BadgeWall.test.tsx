import { describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { BadgeWallItem } from '@spaceport/shared';
import { formatDateTime } from '../lib/format';
import BadgeWall from './BadgeWall';

// BadgeWall 组件单测：已获得/未获得状态渲染、showUnearned 过滤、详情弹窗、空态。

function makeItem(overrides: Partial<BadgeWallItem> = {}): BadgeWallItem {
  return {
    id: 'badge-1',
    key: 'welcome',
    name: '欢迎加入',
    description: '注册空间站通行证后自动获得。',
    icon: '🎉',
    conditionType: 'REGISTER',
    enabled: true,
    sortOrder: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    earned: true,
    grantedAt: '2026-11-20T08:30:00.000Z',
    ...overrides,
  };
}

const earned = makeItem();
const unearned = makeItem({
  id: 'badge-2',
  key: 'event-2026',
  name: '活动勋章',
  icon: '🏆',
  conditionType: 'EXTERNAL',
  earned: false,
  grantedAt: null,
});

describe('BadgeWall', () => {
  it('已获得卡片展示获取时间，未获得卡片灰态加锁', () => {
    render(<BadgeWall items={[earned, unearned]} showUnearned />);

    expect(screen.getByText('欢迎加入')).toBeInTheDocument();
    expect(screen.getByText(formatDateTime(earned.grantedAt))).toBeInTheDocument();

    const lockedCard = screen.getByRole('button', { name: /活动勋章/ });
    expect(lockedCard.className).toContain('grayscale');
    expect(lockedCard.className).toContain('opacity-50');
    expect(screen.getByText('未获得')).toBeInTheDocument();
  });

  it('showUnearned=false 时不渲染未获得勋章', () => {
    render(<BadgeWall items={[earned, unearned]} showUnearned={false} />);
    expect(screen.getByText('欢迎加入')).toBeInTheDocument();
    expect(screen.queryByText('活动勋章')).not.toBeInTheDocument();
  });

  it('点击卡片打开详情弹窗，展示描述与条件标签', () => {
    render(<BadgeWall items={[earned]} showUnearned />);
    fireEvent.click(screen.getByText('欢迎加入'));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('注册空间站通行证后自动获得。')).toBeInTheDocument();
    expect(screen.getByText('自动·注册')).toBeInTheDocument();
    expect(screen.getByText('已获得')).toBeInTheDocument();
    expect(screen.getByText(/获得于/)).toBeInTheDocument();
  });

  it('无勋章时展示空态文案', () => {
    render(<BadgeWall items={[]} showUnearned emptyText="还没有勋章" />);
    expect(screen.getByText('还没有勋章')).toBeInTheDocument();
  });
});