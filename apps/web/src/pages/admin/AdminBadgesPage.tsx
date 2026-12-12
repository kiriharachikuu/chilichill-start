import { useEffect, useState, type FormEvent } from 'react';
import { Award, Pencil, Send, Trash2, UsersRound } from 'lucide-react';
import {
  BADGE_CONDITION_TYPES,
  BADGE_CONDITION_TYPE_LABELS,
  BADGE_GRANT_SOURCE_LABELS,
  badgeAdminInputSchema,
  badgeAdminUpdateSchema,
  isBehaviorBadgeCondition,
  type AdminBadgeView,
  type BadgeConditionType,
  type BadgeGrantSource,
} from '@spaceport/shared';
import { ApiError, api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useToast } from '../../components/Toast';
import { Field, Input, Select, Textarea } from '../../components/Field';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import EmptyState from '../../components/EmptyState';
import Modal from '../../components/Modal';
import Pagination from '../../components/Pagination';
import SectionHeading from '../../components/SectionHeading';
import { useAdminList } from '../../lib/useAdminList';

// ===== 勋章管理 =====
// 配置 CRUD + 手动发放 + 获得记录（分页/撤销）。
// 删除勋章会级联清除用户已获得记录，操作前二次确认。

const GRANTS_PAGE_SIZE = 10;

interface BadgeFormState {
  key: string;
  name: string;
  icon: string;
  description: string;
  conditionType: BadgeConditionType;
  /** 行为类（投稿达标/获赞达标）阈值，正整数字符串；非行为类提交时置空 */
  conditionValue: string;
  enabled: boolean;
  sortOrder: string;
}

function emptyForm(): BadgeFormState {
  return {
    key: '',
    name: '',
    icon: '',
    description: '',
    conditionType: 'EXTERNAL',
    conditionValue: '',
    enabled: true,
    sortOrder: '0',
  };
}

function formFromBadge(badge: AdminBadgeView): BadgeFormState {
  return {
    key: badge.key,
    name: badge.name,
    icon: badge.icon,
    description: badge.description,
    conditionType: badge.conditionType,
    conditionValue: badge.conditionValue != null ? String(badge.conditionValue) : '',
    enabled: badge.enabled,
    sortOrder: String(badge.sortOrder),
  };
}

interface BadgeGrantItem {
  userId: string;
  uid: number;
  nickname: string;
  source: BadgeGrantSource;
  actorType: string | null;
  actorId: string | null;
  createdAt: string;
}

interface GrantsResponse {
  items: BadgeGrantItem[];
  total: number;
  page: number;
  pageSize: number;
}

function BadgeIcon({ icon, name }: { icon: string; name: string }) {
  return /^https?:\/\//.test(icon) ? (
    <img src={icon} alt={name} className="h-8 w-8 rounded-lg object-cover" />
  ) : (
    <span className="text-2xl leading-none">{icon}</span>
  );
}

export default function AdminBadgesPage() {
  const toast = useToast();
  const { items, loading, failed, reload } = useAdminList<AdminBadgeView>((client) =>
    client.get<{ items: AdminBadgeView[] }>('/api/admin/badges').then((result) => result.items),
  );

  // 创建/编辑弹窗
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AdminBadgeView | null>(null);
  const [form, setForm] = useState<BadgeFormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // 删除 / 发放 / 记录 / 撤销
  const [deleting, setDeleting] = useState<AdminBadgeView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [grantingFor, setGrantingFor] = useState<AdminBadgeView | null>(null);
  const [grantUid, setGrantUid] = useState('');
  const [grantSaving, setGrantSaving] = useState(false);
  const [grantsFor, setGrantsFor] = useState<AdminBadgeView | null>(null);
  const [grants, setGrants] = useState<BadgeGrantItem[]>([]);
  const [grantsTotal, setGrantsTotal] = useState(0);
  const [grantsPage, setGrantsPage] = useState(1);
  const [grantsLoading, setGrantsLoading] = useState(false);
  const [grantsReloadKey, setGrantsReloadKey] = useState(0);
  const [revoking, setRevoking] = useState<{ badge: AdminBadgeView; grant: BadgeGrantItem } | null>(null);
  const [revokeSaving, setRevokeSaving] = useState(false);

  // 获得记录分页加载
  useEffect(() => {
    if (!grantsFor) return;
    let alive = true;
    setGrantsLoading(true);
    api
      .get<GrantsResponse>(
        `/api/admin/badges/${grantsFor.id}/grants?page=${grantsPage}&pageSize=${GRANTS_PAGE_SIZE}`,
      )
      .then((result) => {
        if (!alive) return;
        setGrants(result.items);
        setGrantsTotal(result.total);
      })
      .catch(() => {
        if (!alive) return;
        toast.error('获得记录加载失败，请稍后再试');
      })
      .finally(() => {
        if (alive) setGrantsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [grantsFor, grantsPage, grantsReloadKey, toast]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm());
    setServerError(null);
    setEditorOpen(true);
  };

  const openEdit = (badge: AdminBadgeView) => {
    setEditing(badge);
    setForm(formFromBadge(badge));
    setServerError(null);
    setEditorOpen(true);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);

    // 行为类必须带正整数阈值（schema superRefine 校验）；非行为类不提交，服务端置 null
    const behaviorCondition = isBehaviorBadgeCondition(form.conditionType);
    const fields = {
      name: form.name.trim(),
      description: form.description.trim(),
      icon: form.icon.trim() || undefined,
      conditionType: form.conditionType,
      conditionValue: behaviorCondition ? Number(form.conditionValue) : undefined,
      enabled: form.enabled,
      sortOrder: Number(form.sortOrder) || 0,
    };
    const parsed = editing
      ? badgeAdminUpdateSchema.safeParse(fields)
      : badgeAdminInputSchema.safeParse({ key: form.key.trim(), ...fields });
    if (!parsed.success) {
      setServerError(parsed.error.issues[0]?.message ?? '表单校验失败，请检查填写内容');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await api.patch(`/api/admin/badges/${editing.id}`, parsed.data);
        toast.success('勋章已更新');
      } else {
        await api.post('/api/admin/badges', parsed.data);
        toast.success('勋章已创建');
      }
      setEditorOpen(false);
      reload();
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setBusyId(deleting.id);
    try {
      await api.delete(`/api/admin/badges/${deleting.id}`);
      toast.success(`勋章「${deleting.name}」已删除`);
      setDeleting(null);
      reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '删除失败，请稍后再试');
    } finally {
      setBusyId(null);
    }
  };

  const openGrant = (badge: AdminBadgeView) => {
    setGrantingFor(badge);
    setGrantUid('');
  };

  const handleGrant = async (event: FormEvent) => {
    event.preventDefault();
    if (!grantingFor) return;
    const uid = Number(grantUid);
    if (!Number.isInteger(uid) || uid <= 0) {
      toast.error('请输入正确的用户 uid');
      return;
    }
    setGrantSaving(true);
    try {
      const result = await api.post<{ granted: boolean; duplicate: boolean }>(
        `/api/admin/badges/${grantingFor.id}/grant`,
        { uid },
      );
      toast.success(result.granted ? `已向 UID ${uid} 发放勋章` : '该用户已拥有此勋章');
      setGrantingFor(null);
      reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '发放失败，请稍后再试');
    } finally {
      setGrantSaving(false);
    }
  };

  const openGrants = (badge: AdminBadgeView) => {
    setGrantsFor(badge);
    setGrants([]);
    setGrantsTotal(0);
    setGrantsPage(1);
  };

  const handleRevoke = async () => {
    if (!revoking) return;
    setRevokeSaving(true);
    try {
      await api.delete(`/api/admin/badges/${revoking.badge.id}/grants/${revoking.grant.userId}`);
      toast.success(`已撤销 UID ${revoking.grant.uid} 的「${revoking.badge.name}」勋章`);
      setRevoking(null);
      setGrantsReloadKey((key) => key + 1);
      reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '撤销失败，请稍后再试');
    } finally {
      setRevokeSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeading
        eyebrow="Badges"
        title="勋章管理"
        description="配置成就勋章的名称、图标与获取条件；注册类勋章在新用户注册时自动发放，行为类（投稿/获赞达标）达到阈值后自动发放，外部类勋章由接入应用或管理员发放。"
        action={
          <Button size="sm" onClick={openCreate}>
            <Award className="h-4 w-4" /> 新建勋章
          </Button>
        }
      />

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-white/8 bg-white/[0.03]" />
      ) : failed ? (
        <EmptyState
          title="勋章加载失败"
          description="请确认管理员权限与后端服务状态，或稍后重试。"
          icon={Award}
          action={<Button onClick={reload}>重试</Button>}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="还没有勋章"
          description="创建第一枚勋章，让用户在完成指定条件后点亮它。"
          icon={Award}
          action={<Button onClick={openCreate}>新建勋章</Button>}
        />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/8 bg-white/[0.02]">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/8 text-[11px] uppercase tracking-[0.18em] text-muted">
                <th className="px-4 py-3 font-medium">勋章</th>
                <th className="px-4 py-3 font-medium">标识</th>
                <th className="px-4 py-3 font-medium">获取条件</th>
                <th className="px-4 py-3 font-medium">状态</th>
                <th className="px-4 py-3 font-medium">发放数</th>
                <th className="px-4 py-3 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((badge) => (
                <tr key={badge.id} className="border-b border-white/5 align-top last:border-0 hover:bg-white/[0.02]">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <BadgeIcon icon={badge.icon} name={badge.name} />
                      <div className="min-w-0">
                        <div className="font-medium text-ink">{badge.name}</div>
                        <div className="mt-0.5 max-w-64 truncate text-xs text-muted" title={badge.description}>
                          {badge.description || '暂无描述'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-muted">{badge.key}</td>
                  <td className="px-4 py-3">
                    <Badge
                      tone={
                        badge.conditionType === 'REGISTER'
                          ? 'aurora'
                          : isBehaviorBadgeCondition(badge.conditionType)
                            ? 'violet'
                            : 'amber'
                      }
                    >
                      {BADGE_CONDITION_TYPE_LABELS[badge.conditionType]}
                      {badge.conditionValue != null ? ` ≥ ${badge.conditionValue}` : ''}
                    </Badge>
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={badge.enabled ? 'mint' : 'neutral'}>{badge.enabled ? '启用' : '停用'}</Badge>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-muted">{badge.grantCount}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" onClick={() => openGrant(badge)}>
                        <Send className="h-3.5 w-3.5" /> 发放
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => openGrants(badge)}>
                        <UsersRound className="h-3.5 w-3.5" /> 记录
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => openEdit(badge)}>
                        <Pencil className="h-3.5 w-3.5" /> 编辑
                      </Button>
                      <Button variant="danger" size="sm" onClick={() => setDeleting(badge)}>
                        <Trash2 className="h-3.5 w-3.5" /> 删除
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 创建 / 编辑弹窗 */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editing ? `编辑勋章 · ${editing.name}` : '新建勋章'}
        eyebrow={editing ? 'Edit Badge' : 'New Badge'}
        size="md"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <Field
            label="勋章标识（key）"
            required
            hint={editing ? '标识创建后不可修改' : '外部发放接口使用的稳定标识，2-32 位小写字母/数字/下划线/中划线'}
          >
            <Input
              value={form.key}
              onChange={(event) => setForm((prev) => ({ ...prev, key: event.target.value }))}
              placeholder="如 welcome / event-2026"
              maxLength={32}
              disabled={Boolean(editing)}
              required={!editing}
            />
          </Field>
          <Field label="勋章名称" required>
            <Input
              value={form.name}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              placeholder="如 欢迎加入"
              maxLength={24}
              required
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="图标" hint="emoji 或 http(s) 图片地址，留空默认 🏅">
              <Input
                value={form.icon}
                onChange={(event) => setForm((prev) => ({ ...prev, icon: event.target.value }))}
                placeholder="🎉 或 https://…"
                maxLength={500}
              />
            </Field>
            <Field label="排序权重" hint="数字越小越靠前">
              <Input
                type="number"
                value={form.sortOrder}
                onChange={(event) => setForm((prev) => ({ ...prev, sortOrder: event.target.value }))}
              />
            </Field>
          </div>
          <Field label="描述 / 获取方式说明">
            <Textarea
              value={form.description}
              onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
              placeholder="向用户说明这枚勋章的意义与获取方式"
              maxLength={200}
              rows={3}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="获取条件" hint="注册类注册时自动发放；行为类达到阈值后自动发放">
              <Select
                value={form.conditionType}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, conditionType: event.target.value as BadgeConditionType }))
                }
              >
                {BADGE_CONDITION_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {BADGE_CONDITION_TYPE_LABELS[type]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="启用状态" hint="停用后不可发放，且不再出现在勋章墙">
              <label className="flex cursor-pointer items-center gap-2 pt-2 text-sm text-ink">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) => setForm((prev) => ({ ...prev, enabled: event.target.checked }))}
                  className="h-4 w-4 accent-amber"
                />
                启用这枚勋章
              </label>
            </Field>
          </div>

          {/* 行为类条件（投稿达标/获赞达标）才需要达标阈值；非行为类隐藏且不提交 */}
          {isBehaviorBadgeCondition(form.conditionType) ? (
            <Field label="达标阈值" required hint="正整数；用户行为累计达到该数值后自动发放">
              <Input
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={form.conditionValue}
                onChange={(event) => setForm((prev) => ({ ...prev, conditionValue: event.target.value }))}
                placeholder="如 10"
                required
              />
            </Field>
          ) : null}

          {serverError ? (
            <div className="rounded-xl border border-coral/35 bg-coral/10 px-4 py-3 text-xs text-coral">
              {serverError}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => setEditorOpen(false)}>
              取消
            </Button>
            <Button type="submit" loading={saving}>
              {editing ? '保存修改' : '创建勋章'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* 手动发放弹窗 */}
      <Modal
        open={Boolean(grantingFor)}
        onClose={() => setGrantingFor(null)}
        title={grantingFor ? `发放勋章 · ${grantingFor.name}` : '发放勋章'}
        eyebrow="Grant Badge"
        size="sm"
      >
        <form onSubmit={handleGrant} className="space-y-4">
          <Field label="用户 uid" required hint="输入目标用户的 6 位 uid；重复发放不会报错">
            <Input
              value={grantUid}
              onChange={(event) => setGrantUid(event.target.value)}
              placeholder="如 100001"
              inputMode="numeric"
              required
            />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => setGrantingFor(null)}>
              取消
            </Button>
            <Button type="submit" loading={grantSaving}>
              确认发放
            </Button>
          </div>
        </form>
      </Modal>

      {/* 获得记录弹窗 */}
      <Modal
        open={Boolean(grantsFor)}
        onClose={() => setGrantsFor(null)}
        title={grantsFor ? `获得记录 · ${grantsFor.name}` : '获得记录'}
        eyebrow="Badge Grants"
        size="lg"
      >
        {grantsLoading ? (
          <div className="h-40 animate-pulse rounded-xl border border-white/8 bg-white/[0.03]" />
        ) : grants.length === 0 ? (
          <EmptyState title="还没有用户获得这枚勋章" description="可通过「发放」按钮手动发放给指定用户。" icon={Award} />
        ) : (
          <div className="space-y-4">
            <ul className="space-y-2">
              {grants.map((grant) => (
                <li
                  key={grant.userId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-ink">
                      {grant.nickname} <span className="font-mono text-xs text-muted">UID {grant.uid}</span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <Badge tone="aurora">{BADGE_GRANT_SOURCE_LABELS[grant.source] ?? grant.source}</Badge>
                      <span>{formatDateTime(grant.createdAt)}</span>
                    </div>
                  </div>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => grantsFor && setRevoking({ badge: grantsFor, grant })}
                  >
                    撤销
                  </Button>
                </li>
              ))}
            </ul>
            <Pagination
              page={grantsPage}
              pageSize={GRANTS_PAGE_SIZE}
              total={grantsTotal}
              onChange={setGrantsPage}
            />
          </div>
        )}
      </Modal>

      {/* 删除确认 */}
      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除勋章"
        eyebrow="Delete Badge"
        size="sm"
      >
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted">
            确认删除勋章 <span className="font-medium text-ink">{deleting?.name}</span>（
            <span className="font-mono text-xs">{deleting?.key}</span>
            ）吗？所有用户已获得的该勋章记录与发放日志将被一并清除，操作不可恢复。
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button variant="danger" loading={busyId === deleting?.id} onClick={handleDelete}>
              确认删除
            </Button>
          </div>
        </div>
      </Modal>

      {/* 撤销确认 */}
      <Modal
        open={Boolean(revoking)}
        onClose={() => setRevoking(null)}
        title="撤销勋章"
        eyebrow="Revoke Badge"
        size="sm"
      >
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted">
            确认撤销 <span className="font-medium text-ink">{revoking?.grant.nickname}</span>（UID{' '}
            {revoking?.grant.uid}）的「{revoking?.badge.name}」勋章吗？历史发放日志会保留。
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setRevoking(null)}>
              取消
            </Button>
            <Button variant="danger" loading={revokeSaving} onClick={handleRevoke}>
              确认撤销
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}