import { BADGE_CONDITION_TYPE_LABELS, type BadgeWallItem } from '@spaceport/shared';
import { formatDateTime } from '../lib/format';
import Badge from './Badge';
import Modal from './Modal';

interface BadgeDetailModalProps {
  item: BadgeWallItem | null;
  onClose: () => void;
}

// 勋章详情弹窗：数据全部来自墙列表项，无需单独详情接口
export default function BadgeDetailModal({ item, onClose }: BadgeDetailModalProps) {
  return (
    <Modal open={Boolean(item)} onClose={onClose} title={item?.name} eyebrow="Badge" size="sm">
      {item ? (
        <div className="flex flex-col items-center gap-4 text-center">
          {/^https?:\/\//.test(item.icon) ? (
            <img src={item.icon} alt={item.name} className="h-20 w-20 rounded-2xl object-cover" />
          ) : (
            <span className="text-6xl leading-none">{item.icon}</span>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Badge tone={item.earned ? 'mint' : 'neutral'}>{item.earned ? '已获得' : '未获得'}</Badge>
            <Badge tone="amber">{BADGE_CONDITION_TYPE_LABELS[item.conditionType]}</Badge>
          </div>
          {item.description ? (
            <p className="text-sm leading-relaxed text-ink/80">{item.description}</p>
          ) : null}
          {item.earned ? (
            <p className="text-xs text-muted">获得于 {formatDateTime(item.grantedAt)}</p>
          ) : (
            <p className="text-xs text-muted">
              {item.conditionType === 'REGISTER'
                ? '注册空间站通行证后自动获得。'
                : '参与对应外部活动或由管理员发放后获得。'}
            </p>
          )}
        </div>
      ) : null}
    </Modal>
  );
}