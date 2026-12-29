import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  BadgeCheck,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldOff,
  UserRoundCheck,
} from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { buttonClass } from '../components/Button';
import Card from '../components/Card';
import { Field, Input, Textarea } from '../components/Field';
import Badge, { type BadgeTone } from '../components/Badge';
import EmptyState from '../components/EmptyState';
import SectionHeading from '../components/SectionHeading';
import { useToast } from '../components/Toast';

// ─── 数据结构 ───────────────────────────────────────────────────────────────

interface CreatorApplication {
  name: string;
  field: string;
  intro: string;
  work: string;
  proof: string;
}

interface CreatorRecord {
  status: string; // 待审核 / 已认证 / 已驳回 / 已撤销
  title: string;
  reason: string;
  version: string;
  materials: string; // JSON.stringify(CreatorApplication)
  user?: { uid: number; nickname: string };
}

type MaterialKey = keyof CreatorApplication;

const MATERIAL_FIELDS: {
  key: MaterialKey;
  label: string;
  maxLength: number;
  rows: number;
  hint?: string;
  placeholder?: string;
}[] = [
  {
    key: 'name',
    label: '创作者名称',
    maxLength: 50,
    rows: 1,
    placeholder: '常用的创作署名或昵称',
  },
  {
    key: 'field',
    label: '创作领域',
    maxLength: 40,
    rows: 1,
    placeholder: '如：插画、音乐、视频剪辑',
  },
  {
    key: 'intro',
    label: '个人介绍',
    maxLength: 500,
    rows: 4,
    hint: '介绍你的创作经历与代表作品方向',
  },
  {
    key: 'work',
    label: '代表作品链接',
    maxLength: 500,
    rows: 1,
    hint: '请填写 https:// 开头的作品页面地址',
    placeholder: 'https://',
  },
  {
    key: 'proof',
    label: '归属证明',
    maxLength: 1000,
    rows: 4,
    hint: '说明账号归属关系即可（如平台昵称与 UID）；请勿提交密码、证件号码等敏感信息',
  },
];

const STATUS_META: Record<string, { tone: BadgeTone; hint: string }> = {
  待审核: { tone: 'amber', hint: '管理员会尽快处理，审核结果将通过站内通知发送。' },
  已认证: { tone: 'mint', hint: '昵称旁已展示认证标识，感谢你对社区创作的贡献。' },
  已驳回: { tone: 'coral', hint: '可根据驳回原因补充材料后重新提交。' },
  已撤销: { tone: 'neutral', hint: '认证已被管理员撤销，如需恢复请重新提交申请。' },
};

const PAGE_SIZE = 20;

function parseMaterials(raw: string | undefined): Partial<CreatorApplication> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Partial<CreatorApplication>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// ─── 用户端 ─────────────────────────────────────────────────────────────────

function StatusCard({ record }: { record: CreatorRecord }) {
  const meta = STATUS_META[record.status] ?? { tone: 'neutral' as BadgeTone, hint: '' };
  const materials = parseMaterials(record.materials);
  return (
    <Card className="space-y-4" hover={false}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
          <BadgeCheck className="h-4 w-4 text-amber" /> 认证状态
        </p>
        <Badge tone={meta.tone}>{record.status}</Badge>
      </div>
      {record.status === '已认证' && record.title ? (
        <p className="text-sm text-ink">
          认证头衔：<span className="font-bold">{record.title}</span>
        </p>
      ) : null}
      {(record.status === '已驳回' || record.status === '已撤销') && record.reason ? (
        <Field label={record.status === '已驳回' ? '驳回原因' : '撤销原因'}>
          <p className="rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-sm leading-relaxed text-ink">
            {record.reason}
          </p>
        </Field>
      ) : null}
      {materials.work ? (
        <p className="text-xs text-muted">
          代表作品：
          <a
            href={materials.work}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-bold text-amber hover:underline"
          >
            {materials.work} <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </p>
      ) : null}
      {meta.hint ? <p className="text-xs leading-relaxed text-muted">{meta.hint}</p> : null}
    </Card>
  );
}

function ApplicationForm({
  record,
  onSubmitted,
}: {
  record: CreatorRecord | null;
  onSubmitted: () => void;
}) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const materials = parseMaterials(record?.materials);
  const isReapply = !!record;

  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (saving) return;
      const data = new FormData(event.currentTarget);
      const payload = Object.fromEntries(MATERIAL_FIELDS.map((f) => [f.key, String(data.get(f.key) ?? '').trim()]));
      setSaving(true);
      try {
        await api.post('/api/creator', payload);
        toast.success('认证申请已提交，请等待审核');
        onSubmitted();
      } catch (error) {
        toast.error(error instanceof ApiError ? error.message : '提交失败，请稍后再试');
      } finally {
        setSaving(false);
      }
    },
    [saving, toast, onSubmitted],
  );

  return (
    <Card hover={false}>
      <form className="space-y-5" onSubmit={(event) => void submit(event)}>
        <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
          <BadgeCheck className="h-4 w-4 text-amber" />
          {isReapply ? '重新提交认证申请' : '提交认证申请'}
        </p>
        {isReapply ? (
          <p className="text-xs leading-relaxed text-muted">上次填写的材料已自动回填，可直接修改后重新提交。</p>
        ) : null}
        {MATERIAL_FIELDS.map((f) => (
          <Field key={f.key} label={f.label} hint={f.hint}>
            {f.rows > 1 ? (
              <Textarea
                name={f.key}
                rows={f.rows}
                maxLength={f.maxLength}
                placeholder={f.placeholder}
                defaultValue={materials[f.key] ?? ''}
                required
              />
            ) : (
              <Input
                name={f.key}
                type={f.key === 'work' ? 'url' : 'text'}
                maxLength={f.maxLength}
                placeholder={f.placeholder}
                defaultValue={materials[f.key] ?? ''}
                required
              />
            )}
          </Field>
        ))}
        <p className="text-xs leading-relaxed text-muted">
          通过后，昵称旁会展示认证标识与认证头衔。申请材料仅本人与管理员可见。
        </p>
        <div className="flex justify-end border-t border-white/10 pt-4">
          <button
            type="submit"
            disabled={saving}
            className={buttonClass({ size: 'sm' })}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />}
            {saving ? '提交中…' : '提交申请'}
          </button>
        </div>
      </form>
    </Card>
  );
}

// ─── 管理端 ─────────────────────────────────────────────────────────────────

type DecideAction = 'approve' | 'reject' | 'revoke';

function AdminCreatorCard({
  record,
  busy,
  onDecide,
}: {
  record: CreatorRecord;
  busy: boolean;
  onDecide: (action: DecideAction, value: string) => void;
}) {
  const [value, setValue] = useState('');
  const pending = record.status === '待审核';
  const materials = parseMaterials(record.materials);
  const meta = STATUS_META[record.status];
  const canSubmit = value.trim().length > 0 && !busy;

  return (
    <Card className="space-y-4" hover={false}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-extrabold text-ink">
          {record.user?.nickname ?? '未知用户'} · UID {record.user?.uid ?? '-'}
        </p>
        <Badge tone={meta?.tone ?? 'neutral'}>
          {record.status}
          {record.title ? ` · ${record.title}` : ''}
        </Badge>
      </div>
      {pending ? (
        <dl className="space-y-2.5 rounded-xl border border-white/10 bg-white/[0.04] p-4 text-xs leading-relaxed">
          <div>
            <dt className="font-bold text-muted">创作者名称</dt>
            <dd className="mt-0.5 text-ink">{materials.name || '-'}</dd>
          </div>
          <div>
            <dt className="font-bold text-muted">创作领域</dt>
            <dd className="mt-0.5 text-ink">{materials.field || '-'}</dd>
          </div>
          <div>
            <dt className="font-bold text-muted">个人介绍</dt>
            <dd className="mt-0.5 whitespace-pre-line text-ink">{materials.intro || '-'}</dd>
          </div>
          <div>
            <dt className="font-bold text-muted">代表作品链接</dt>
            <dd className="mt-0.5">
              {materials.work ? (
                <a
                  href={materials.work}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 break-all font-bold text-amber hover:underline"
                >
                  {materials.work} <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              ) : (
                '-'
              )}
            </dd>
          </div>
          <div>
            <dt className="font-bold text-muted">归属证明</dt>
            <dd className="mt-0.5 whitespace-pre-line text-ink">{materials.proof || '-'}</dd>
          </div>
        </dl>
      ) : null}
      <div className="flex flex-wrap items-end gap-3 border-t border-white/10 pt-4">
        <Field
          label={pending ? '认证头衔' : record.status === '已认证' ? '撤销原因' : '操作原因'}
          hint={pending ? '将展示在认证标识中，如：插画师、音乐制作人' : '原因将通过站内通知告知本人'}
          className="min-w-0 flex-1 basis-64"
        >
          <Input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            maxLength={pending ? 40 : 200}
            placeholder={pending ? '如：插画师' : '如：长期未活跃，暂停认证'}
          />
        </Field>
        {pending ? (
          <>
            <button
              type="button"
              disabled={!canSubmit}
              className={buttonClass({ size: 'sm' })}
              onClick={() => onDecide('approve', value.trim())}
            >
              <BadgeCheck className="h-3.5 w-3.5" /> 通过认证
            </button>
            <button
              type="button"
              disabled={!canSubmit}
              className={buttonClass({ variant: 'danger', size: 'sm' })}
              onClick={() => onDecide('reject', value.trim())}
            >
              <ShieldOff className="h-3.5 w-3.5" /> 驳回申请
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={!canSubmit}
            className={buttonClass({ variant: 'danger', size: 'sm' })}
            onClick={() => onDecide('revoke', value.trim())}
          >
            <ShieldOff className="h-3.5 w-3.5" /> 撤销认证
          </button>
        )}
      </div>
    </Card>
  );
}

function GrantCard({ busy, onGrant }: { busy: boolean; onGrant: (uid: number, title: string) => void }) {
  const [uid, setUid] = useState('');
  const [title, setTitle] = useState('');
  const parsedUid = Number(uid);
  const canSubmit = Number.isInteger(parsedUid) && parsedUid > 0 && title.trim().length > 0 && !busy;

  return (
    <Card hover={false}>
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) onGrant(parsedUid, title.trim());
        }}
      >
        <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
          <UserRoundCheck className="h-4 w-4 text-amber" /> 直接授予认证
        </p>
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <Field label="用户 UID" hint="个人空间地址中的数字">
            <Input
              value={uid}
              onChange={(event) => setUid(event.target.value.replace(/\D/g, ''))}
              inputMode="numeric"
              placeholder="100001"
            />
          </Field>
          <Field label="认证头衔" hint="将展示在认证标识中，如：插画师、音乐制作人">
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={40}
              placeholder="如：插画师"
            />
          </Field>
        </div>
        <div className="flex justify-end border-t border-white/10 pt-4">
          <button type="submit" disabled={!canSubmit} className={buttonClass({ size: 'sm' })}>
            <BadgeCheck className="h-3.5 w-3.5" /> 直接授予
          </button>
        </div>
      </form>
    </Card>
  );
}

// ─── 页面 ───────────────────────────────────────────────────────────────────

export default function CreatorPage({ admin = false }: { admin?: boolean }) {
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<null | 'login' | 'error'>(null);
  const [record, setRecord] = useState<CreatorRecord | null>(null);
  const [records, setRecords] = useState<CreatorRecord[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(null);
    try {
      if (admin) {
        setRecords(await api.get<CreatorRecord[]>('/api/admin/creators', { page }));
      } else {
        setRecord((await api.get<{ record: CreatorRecord | null }>('/api/creator')).record ?? null);
      }
    } catch (error) {
      setFailed(error instanceof ApiError && error.status === 401 ? 'login' : 'error');
    } finally {
      setLoading(false);
    }
  }, [admin, page]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const refresh = useCallback(() => setRevision((n) => n + 1), []);

  const decide = useCallback(
    async (target: CreatorRecord, action: DecideAction, value: string) => {
      if (busy) return;
      setBusy(true);
      try {
        await api.post('/api/admin/creators', {
          action,
          uid: target.user?.uid,
          version: target.version,
          value,
        });
        toast.success(
          action === 'approve' ? '已通过认证' : action === 'reject' ? '已驳回申请' : '已撤销认证',
        );
        refresh();
      } catch (error) {
        toast.error(error instanceof ApiError ? error.message : '操作失败，请稍后再试');
      } finally {
        setBusy(false);
      }
    },
    [busy, toast, refresh],
  );

  const grant = useCallback(
    async (uid: number, title: string) => {
      if (busy) return;
      setBusy(true);
      try {
        await api.post('/api/admin/creators', { action: 'grant', uid, value: title });
        toast.success('认证已授予');
        refresh();
      } catch (error) {
        toast.error(error instanceof ApiError ? error.message : '操作失败，请稍后再试');
      } finally {
        setBusy(false);
      }
    },
    [busy, toast, refresh],
  );

  if (failed) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 lg:py-10">
        <Card className="flex flex-col items-center gap-3 px-4 py-10 text-sm text-muted" hover={false}>
          {failed === 'login' ? '请先登录后查看创作者认证' : '页面加载失败，请稍后再试'}
          {failed === 'login' ? (
            <Link to="/login?next=%2Fme%2Fcreator" className={buttonClass({ size: 'sm' })}>
              去登录
            </Link>
          ) : (
            <button type="button" className={buttonClass({ variant: 'ghost', size: 'sm' })} onClick={() => refresh()}>
              <RefreshCw className="h-3.5 w-3.5" /> 重试
            </button>
          )}
        </Card>
      </div>
    );
  }

  if (admin) {
    const hasNext = records.length >= PAGE_SIZE;
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
        <SectionHeading
          eyebrow="Admin · Creator"
          title="创作者认证管理"
          description="审核用户提交的认证申请，或按 UID 直接授予；所有操作都会记录到管理员审计日志。"
          action={
            <Link to="/admin" className={buttonClass({ variant: 'ghost', size: 'sm' })}>
              <ArrowLeft className="h-3.5 w-3.5" /> 返回后台
            </Link>
          }
        />
        <GrantCard busy={busy} onGrant={(uid, title) => void grant(uid, title)} />
        {loading ? (
          <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted" hover={false}>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 认证记录加载中…
          </Card>
        ) : records.length === 0 ? (
          <EmptyState
            title="暂无认证记录"
            description="用户提交申请或管理员授予认证后会出现在这里。"
            icon={BadgeCheck}
            compact
          />
        ) : (
          <>
            {records.map((entry) => (
              <AdminCreatorCard key={entry.version} record={entry} busy={busy} onDecide={(action, value) => void decide(entry, action, value)} />
            ))}
            <div className="flex items-center justify-center gap-4">
              <button
                type="button"
                className={buttonClass({ variant: 'secondary', size: 'sm' })}
                disabled={page === 1}
                onClick={() => setPage((n) => Math.max(1, n - 1))}
              >
                上一页
              </button>
              <span className="text-xs text-muted">第 {page} 页</span>
              <button
                type="button"
                className={buttonClass({ variant: 'secondary', size: 'sm' })}
                disabled={!hasNext}
                onClick={() => setPage((n) => n + 1)}
              >
                下一页
              </button>
            </div>
          </>
        )}
      </div>
    );
  }

  const canApply = !record || record.status === '已驳回' || record.status === '已撤销';

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
      <SectionHeading
        eyebrow="Creator Verification"
        title="创作者认证"
        description="提交创作领域、代表作品与归属证明，通过审核后昵称旁会展示专属认证标识。"
        action={
          <Link to="/me" className={buttonClass({ variant: 'ghost', size: 'sm' })}>
            <ArrowLeft className="h-3.5 w-3.5" /> 返回个人中心
          </Link>
        }
      />
      {loading ? (
        <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted" hover={false}>
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 认证状态加载中…
        </Card>
      ) : (
        <>
          {record ? <StatusCard record={record} /> : null}
          {canApply ? (
            <ApplicationForm record={record} onSubmitted={() => refresh()} />
          ) : (
            <Card hover={false} className="text-xs leading-relaxed text-muted">
              当前认证状态不支持重复提交；如需修改认证信息请联系管理员处理。
            </Card>
          )}
        </>
      )}
    </div>
  );
}
