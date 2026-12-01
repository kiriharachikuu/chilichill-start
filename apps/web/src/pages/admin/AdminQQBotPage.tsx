import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Loader2,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  SendHorizonal,
  Trash2,
} from 'lucide-react';
import {
  QQ_BOT_DEFAULT_DAILY_REPORT_TIME,
  QQ_BOT_DEFAULT_NOTIFY,
  QQ_BOT_SECRET_KEEP,
  type QQBotNotifySettings,
  type QQBotSettings,
  type QQBotTestType,
} from '@spaceport/shared';
import { ApiError, api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import Button from '../../components/Button';
import Card from '../../components/Card';
import { Field, Input, Select } from '../../components/Field';
import Modal from '../../components/Modal';
import SectionHeading from '../../components/SectionHeading';
import { useToast } from '../../components/Toast';

const SECRET_PLACEHOLDER = '已配置，留空表示保留现有密钥';

interface QQBotForm {
  appId: string;
  appSecret: string;
  groupOpenId: string;
  channelId: string;
  enabled: boolean;
  notify: QQBotNotifySettings;
  dailyReportTime: string;
  siteBaseUrl: string;
}

const EMPTY_QQ_BOT: QQBotForm = {
  appId: '',
  appSecret: '',
  groupOpenId: '',
  channelId: '',
  enabled: false,
  notify: QQ_BOT_DEFAULT_NOTIFY,
  dailyReportTime: QQ_BOT_DEFAULT_DAILY_REPORT_TIME,
  siteBaseUrl: '',
};

interface NotifyTypeMeta {
  key: keyof QQBotNotifySettings;
  testType: QQBotTestType;
  label: string;
  hint: string;
}

// 管理提醒：可分类型开关的推送事件（发到管理目标群/频道）
const ADMIN_NOTIFY_TYPES: NotifyTypeMeta[] = [
  { key: 'submission', testType: 'submission', label: '投稿提醒', hint: '用户新增/修改投稿时推送' },
  { key: 'report', testType: 'report', label: '举报提醒', hint: '收到评论举报时推送' },
  { key: 'dailyReport', testType: 'daily', label: '数据日报', hint: '每天定时推送前一天的数据汇总' },
];

// 粉丝群推送：审核通过后发到勾选「上新推送」的粉丝群
const FAN_NOTIFY_TYPES: NotifyTypeMeta[] = [
  { key: 'newGroup', testType: 'newGroup', label: '新粉丝群上架', hint: '新粉丝群审核通过后推送群号与二维码图' },
  { key: 'newSite', testType: 'newSite', label: '新站点收录', hint: '新站点审核通过后推送站点链接' },
];

interface QQBotTestResult {
  ok: boolean;
  sent: string[];
  error?: string;
}

// WebSocket / webhook 捕获的群（机器人被拉入群或群内被 @ 后自动记录）
interface QQBotBoundGroupItem {
  groupOpenId: string;
  name: string | null;
  source: string;
  fanPushEnabled: boolean;
  lastSeenAt: string;
}

const GROUP_SOURCE_LABELS: Record<string, string> = {
  GROUP_ADD_ROBOT: '拉入群',
  GROUP_AT_MESSAGE_CREATE: '群内 @',
  MANUAL: '手动录入',
};

// WebSocket 连接诊断状态（排查拉群后捕获不到群 OpenID）
interface QQBotWSStatus {
  enabled: boolean;
  running: boolean;
  connected: boolean;
  readyAt: string | null;
  lastEventType: string | null;
  lastEventAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

interface QQBotGuildOption {
  id: string;
  name: string;
}

interface QQBotChannelOption {
  id: string;
  name: string;
}

interface QQBotGuildListResult {
  ok: boolean;
  guilds: QQBotGuildOption[];
  error?: string;
}

interface QQBotChannelListResult {
  ok: boolean;
  channels: QQBotChannelOption[];
  error?: string;
}

// QQ 机器人独立后台页：基础配置 + 管理提醒 + 粉丝群上新推送
export default function AdminQQBotPage() {
  const toast = useToast();
  const [form, setForm] = useState<QQBotForm>(EMPTY_QQ_BOT);
  const [hasAppSecret, setHasAppSecret] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingType, setTestingType] = useState<QQBotTestType | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // 频道选择器状态
  const [pickerOpen, setPickerOpen] = useState(false);
  const [guilds, setGuilds] = useState<QQBotGuildOption[]>([]);
  const [guildId, setGuildId] = useState('');
  const [channels, setChannels] = useState<QQBotChannelOption[]>([]);
  const [channelPick, setChannelPick] = useState('');
  const [loadingGuilds, setLoadingGuilds] = useState(false);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const [pickerError, setPickerError] = useState('');
  // 捕获的群列表（管理目标下拉数据源 + 粉丝推送勾选）
  const [boundGroups, setBoundGroups] = useState<QQBotBoundGroupItem[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [patchingId, setPatchingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<QQBotBoundGroupItem | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  // 手动录入表单
  const [manualOpenId, setManualOpenId] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualSaving, setManualSaving] = useState(false);
  const [manualError, setManualError] = useState('');

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: QQBotSettings }>('/api/admin/qq-bot');
      const item = res.item;
      setHasAppSecret(item.appSecret === QQ_BOT_SECRET_KEEP);
      setForm({
        appId: item.appId,
        appSecret: item.appSecret === QQ_BOT_SECRET_KEEP ? '' : item.appSecret,
        groupOpenId: item.groupOpenId ?? '',
        channelId: item.channelId ?? '',
        enabled: item.enabled,
        notify: item.notify ?? EMPTY_QQ_BOT.notify,
        dailyReportTime: item.dailyReportTime ?? QQ_BOT_DEFAULT_DAILY_REPORT_TIME,
        siteBaseUrl: item.siteBaseUrl ?? '',
      });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const [wsStatus, setWsStatus] = useState<QQBotWSStatus | null>(null);
  // 粉丝推送测试的指定目标群（留空则广播到勾选群）
  const [fanTestOpenId, setFanTestOpenId] = useState('');

  const fetchWSStatus = useCallback(async () => {
    try {
      const res = await api.get<QQBotWSStatus>('/api/admin/qq-bot/ws-status');
      setWsStatus(res);
    } catch {
      setWsStatus(null);
    }
  }, []);

  const fetchBoundGroups = useCallback(async () => {
    setGroupsLoading(true);
    setGroupsFailed(false);
    try {
      const res = await api.get<{ items: QQBotBoundGroupItem[] }>('/api/admin/qq-bot/groups');
      setBoundGroups(res.items);
    } catch {
      setGroupsFailed(true);
    } finally {
      setGroupsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
    void fetchBoundGroups();
    void fetchWSStatus();
  }, [fetchSettings, fetchBoundGroups, fetchWSStatus]);

  // 打开/关闭频道选择面板；打开时拉取机器人所在频道列表
  const toggleGuildPicker = useCallback(() => {
    const next = !pickerOpen;
    setPickerOpen(next);
    if (!next) return;
    setPickerError('');
    setLoadingGuilds(true);
    api
      .get<QQBotGuildListResult>('/api/admin/qq-bot/guilds')
      .then((res) => {
        if (res.ok) {
          setGuilds(res.guilds);
        } else {
          setPickerError(res.error ?? '频道列表获取失败');
        }
      })
      .catch((error) => {
        setPickerError(error instanceof ApiError ? error.message : '频道列表获取失败');
      })
      .finally(() => setLoadingGuilds(false));
  }, [pickerOpen]);

  // 选择频道后联动拉取其文字子频道列表
  const onPickGuild = useCallback((value: string) => {
    setGuildId(value);
    setChannels([]);
    setChannelPick('');
    setPickerError('');
    if (!value) return;
    setLoadingChannels(true);
    api
      .get<QQBotChannelListResult>(`/api/admin/qq-bot/guilds/${encodeURIComponent(value)}/channels`)
      .then((res) => {
        if (res.ok) {
          setChannels(res.channels);
        } else {
          setPickerError(res.error ?? '子频道列表获取失败');
        }
      })
      .catch((error) => {
        setPickerError(error instanceof ApiError ? error.message : '子频道列表获取失败');
      })
      .finally(() => setLoadingChannels(false));
  }, []);

  const confirmChannel = useCallback(() => {
    if (!channelPick) return;
    setForm({ ...form, channelId: channelPick });
    setPickerOpen(false);
  }, [channelPick, form]);

  const validate = useCallback((): boolean => {
    const next: Record<string, string> = {};
    if (!form.appId.trim()) next['appId'] = 'AppID 不能为空';
    if (!form.appSecret.trim() && !hasAppSecret) next['appSecret'] = 'AppSecret 不能为空';
    if (
      form.enabled &&
      !form.groupOpenId.trim() &&
      !form.channelId.trim() &&
      !boundGroups.some((group) => group.fanPushEnabled)
    ) {
      next['targets'] = '启用前请填写群 OpenID / 频道子频道 ID，或在下方勾选粉丝推送群';
    }
    if (form.enabled && form.notify.dailyReport && !/^([01]\d|2[0-3]):[0-5]\d$/.test(form.dailyReportTime.trim())) {
      next['dailyReportTime'] = '日报时间格式应为 HH:mm';
    }
    if (form.siteBaseUrl.trim() && !/^https?:\/\/.+/i.test(form.siteBaseUrl.trim())) {
      next['siteBaseUrl'] = '站点地址需为完整 URL，如 https://example.com';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [form, hasAppSecret, boundGroups]);

  /** 保存当前表单；返回是否保存成功（测试发送前先保存） */
  const save = useCallback(async (): Promise<boolean> => {
    if (!validate()) return false;
    setSaving(true);
    try {
      await api.put<{ item: QQBotSettings }>('/api/admin/qq-bot', {
        // AppSecret 留空且已配置过时传哨兵值，表示保留现有密钥
        appId: form.appId.trim(),
        appSecret: form.appSecret.trim() ? form.appSecret.trim() : hasAppSecret ? QQ_BOT_SECRET_KEEP : '',
        groupOpenId: form.groupOpenId.trim() || null,
        channelId: form.channelId.trim() || null,
        enabled: form.enabled,
        notify: form.notify,
        dailyReportTime: form.dailyReportTime.trim() || QQ_BOT_DEFAULT_DAILY_REPORT_TIME,
        siteBaseUrl: form.siteBaseUrl.trim(),
      });
      toast.success('QQ 机器人设置已保存并生效');
      void fetchSettings();
      void fetchWSStatus();
      return true;
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
      return false;
    } finally {
      setSaving(false);
    }
  }, [validate, form, hasAppSecret, toast, fetchSettings]);

  // 测试推送前先保存，保证用后台最新配置发送
  const sendTest = useCallback(async (type: QQBotTestType = 'general') => {
    if (testingType) return;
    const saved = await save();
    if (!saved) return;
    setTestingType(type);
    try {
      const fanTarget = fanTestOpenId.trim();
      const res = await api.post<QQBotTestResult>('/api/admin/qq-bot/test', {
        type,
        ...((type === 'newGroup' || type === 'newSite') && fanTarget ? { groupOpenId: fanTarget } : {}),
      });
      if (res.ok) {
        toast.success(`测试消息已发送：${res.sent.join('、')}`);
      } else {
        toast.error(res.error ?? '测试消息发送失败');
      }
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '测试发送失败，请稍后再试');
    } finally {
      setTestingType(null);
    }
  }, [testingType, save, toast, fanTestOpenId]);

  // 勾选/取消「上新推送」：即时 PATCH，不随表单保存
  const toggleFanPush = useCallback(async (group: QQBotBoundGroupItem) => {
    if (patchingId) return;
    setPatchingId(group.groupOpenId);
    try {
      const res = await api.patch<{ item: QQBotBoundGroupItem }>(
        `/api/admin/qq-bot/groups/${encodeURIComponent(group.groupOpenId)}`,
        { fanPushEnabled: !group.fanPushEnabled },
      );
      setBoundGroups((prev) =>
        prev.map((item) => (item.groupOpenId === res.item.groupOpenId ? res.item : item)),
      );
      toast.success(res.item.fanPushEnabled ? '已开启该群的上新推送' : '已关闭该群的上新推送');
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '更新失败，请稍后再试');
    } finally {
      setPatchingId(null);
    }
  }, [patchingId, toast]);

  const confirmDelete = useCallback(async () => {
    if (!deleting) return;
    setDeletingBusy(true);
    try {
      await api.delete<{ ok: boolean }>(`/api/admin/qq-bot/groups/${encodeURIComponent(deleting.groupOpenId)}`);
      setBoundGroups((prev) => prev.filter((item) => item.groupOpenId !== deleting.groupOpenId));
      toast.success('群记录已删除');
      setDeleting(null);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '删除失败，请稍后再试');
    } finally {
      setDeletingBusy(false);
    }
  }, [deleting, toast]);

  // 手动录入兜底：upsert，不改已有勾选
  const submitManualGroup = useCallback(async () => {
    if (manualSaving) return;
    const openid = manualOpenId.trim();
    if (!openid || openid.length > 64) {
      setManualError('群 OpenID 需为 1-64 个字符');
      return;
    }
    setManualError('');
    setManualSaving(true);
    try {
      await api.post<{ item: QQBotBoundGroupItem }>('/api/admin/qq-bot/groups', {
        groupOpenId: openid,
        name: manualName.trim() || undefined,
      });
      toast.success('群已录入，可在列表勾选上新推送');
      setManualOpenId('');
      setManualName('');
      void fetchBoundGroups();
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '录入失败，请稍后再试');
    } finally {
      setManualSaving(false);
    }
  }, [manualSaving, manualOpenId, manualName, toast, fetchBoundGroups]);

  const errorOf = (key: string) => errors[key];

  // WebSocket 诊断条：区分未启用 / 未就绪（鉴权失败等）/ 已连接三种状态
  const renderWSStatus = () => {
    if (!wsStatus) return null;
    const ready = wsStatus.running && wsStatus.connected && Boolean(wsStatus.readyAt);
    const label = !wsStatus.enabled
      ? '机器人未启用：开启总开关并保存后才会连接 WebSocket'
      : ready
        ? `WebSocket 已连接（${formatDateTime(wsStatus.readyAt!)} 鉴权通过）`
        : wsStatus.running
          ? 'WebSocket 未就绪：连接中或鉴权未通过'
          : 'WebSocket 未启动';
    const dot = ready ? 'bg-amber' : wsStatus.enabled ? 'bg-coral' : 'bg-muted';
    return (
      <div className="space-y-1 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
        <p className="flex items-center gap-2 font-bold text-ink">
          <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
          {label}
        </p>
        {wsStatus.lastEventAt ? (
          <p>
            最近收到事件：{wsStatus.lastEventType}（{formatDateTime(wsStatus.lastEventAt)}）
          </p>
        ) : null}
        {wsStatus.lastError ? (
          <p className="text-coral">
            最近错误：{wsStatus.lastError}
            {wsStatus.lastErrorAt ? `（${formatDateTime(wsStatus.lastErrorAt)}）` : ''}
          </p>
        ) : null}
        {ready && !wsStatus.lastEventAt ? (
          <p>
            已连接但尚未收到群事件：请检查开放平台是否配置了 Webhook 回调地址（配置后事件走回调、WebSocket
            收不到）、机器人是否已发布上线（未发布时仅沙箱环境配置的群可用）、群聊事件订阅权限是否开通。
          </p>
        ) : null}
      </div>
    );
  };

  // 推送类型开关卡片：管理提醒与粉丝推送共用（含分类型测试按钮）
  const renderNotifyCard = (item: NotifyTypeMeta) => {
    const active = form.notify[item.key];
    return (
      <div
        key={item.key}
        role="button"
        tabIndex={0}
        onClick={() => setForm({ ...form, notify: { ...form.notify, [item.key]: !active } })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setForm({ ...form, notify: { ...form.notify, [item.key]: !active } });
          }
        }}
        className={`flex cursor-pointer flex-col items-start gap-1.5 rounded-xl border px-4 py-3 text-left transition ${
          active ? 'border-amber/70 bg-amber/10' : 'border-white/10 bg-white/[0.04] hover:border-white/25'
        }`}
      >
        <span className="flex w-full items-center gap-2 text-sm font-extrabold text-ink">
          <SendHorizonal className={`h-4 w-4 ${active ? 'text-amber' : 'text-muted'}`} />
          {item.label}
        </span>
        <span className="text-[11px] leading-snug text-muted">{item.hint}</span>
        <span className="flex w-full items-center justify-between">
          <span className={`text-[11px] font-bold ${active ? 'text-amber' : 'text-muted'}`}>
            {active ? '已开启' : '已关闭'}
          </span>
          <button
            type="button"
            title="先保存配置，再发送该类型的测试推送"
            disabled={testingType !== null || saving}
            onClick={(event) => {
              event.stopPropagation();
              void sendTest(item.testType);
            }}
            className="rounded-lg border border-white/10 px-2 py-0.5 text-[11px] text-muted transition hover:border-amber/60 hover:text-amber disabled:cursor-not-allowed disabled:opacity-50"
          >
            {testingType === item.testType ? '发送中…' : '测试推送'}
          </button>
        </span>
      </div>
    );
  };

  const saveButton = (
    <Button
      variant="primary"
      size="sm"
      disabled={saving || testingType !== null}
      icon={saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
      onClick={() => void save()}
    >
      {saving ? '保存中…' : '保存设置'}
    </Button>
  );

  return (
    <div className="space-y-6">
      <SectionHeading
        eyebrow="QQ Bot"
        title="QQ 机器人"
        description="配置官方机器人推送：管理提醒发到管理目标，粉丝群上新推送到勾选的粉丝群；保存后即时生效"
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void fetchSettings();
              void fetchBoundGroups();
              void fetchWSStatus();
            }}
            disabled={loading}
          >
            刷新
          </Button>
        }
      />

      {loading ? (
        <Card className="flex items-center justify-center px-4 py-16 text-sm text-muted">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> QQ 机器人设置加载中…
        </Card>
      ) : failed ? (
        <Card className="flex items-center justify-center gap-3 px-4 py-16 text-sm text-muted">
          QQ 机器人设置加载失败
          <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
            重试
          </Button>
        </Card>
      ) : (
        <>
          {/* 区块一：基础配置 */}
          <Card className="space-y-6 p-5 sm:p-6">
            <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
              <Bot className="h-4 w-4 text-amber" />
              基础配置
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="AppID" required error={errorOf('appId')} hint="QQ 开放平台机器人管理端的 AppID">
                <Input
                  value={form.appId}
                  maxLength={64}
                  onChange={(event) => setForm({ ...form, appId: event.target.value })}
                  placeholder="例如 102xxxxxx"
                />
              </Field>
              <Field label="AppSecret" required error={errorOf('appSecret')}>
                <Input
                  type="password"
                  value={form.appSecret}
                  onChange={(event) => setForm({ ...form, appSecret: event.target.value })}
                  placeholder={hasAppSecret ? SECRET_PLACEHOLDER : '机器人管理端的 AppSecret'}
                />
              </Field>
            </div>
            <Field
              label="站点公网地址"
              error={errorOf('siteBaseUrl')}
              hint="用于推送中的空间站页面链接与相对路径二维码补全，需完整 URL（如 https://example.com）；留空则推送不带链接"
            >
              <Input
                value={form.siteBaseUrl}
                maxLength={500}
                onChange={(event) => setForm({ ...form, siteBaseUrl: event.target.value })}
                placeholder="例如 https://chilichill.example.com"
              />
            </Field>
            <Field label="机器人总开关" hint="开启后按下方各类型开关推送消息；关闭时不推送任何消息">
              <div className="grid gap-3 sm:grid-cols-2">
                {([true, false] as const).map((value) => {
                  const active = form.enabled === value;
                  return (
                    <button
                      key={String(value)}
                      type="button"
                      onClick={() => setForm({ ...form, enabled: value })}
                      className={`flex flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left transition ${
                        active ? 'border-amber/70 bg-amber/10' : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                      }`}
                    >
                      <span className="flex w-full items-center gap-2 text-sm font-extrabold text-ink">
                        <SendHorizonal className={`h-4 w-4 ${active ? 'text-amber' : 'text-muted'}`} />
                        {value ? '开启提醒' : '关闭提醒'}
                      </span>
                      <span className="text-[11px] leading-snug text-muted">
                        {value ? '按下方各类型开关推送机器人消息' : '投稿仍会进入审核队列，但不推送机器人消息'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Field>
            <div className="flex items-center justify-end border-t border-white/10 pt-4">
              {saveButton}
            </div>
          </Card>

          {/* 区块二：管理提醒（投稿/举报/日报，发到管理目标群或频道） */}
          <Card className="space-y-6 p-5 sm:p-6">
            <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
              <MessageSquare className="h-4 w-4 text-amber" />
              管理提醒
            </p>
            <Field
              label="推送类型"
              hint="分别控制哪类事件推送机器人消息；总开关关闭时不推送任何消息"
            >
              <div className="grid gap-3 sm:grid-cols-3">
                {ADMIN_NOTIFY_TYPES.map(renderNotifyCard)}
              </div>
            </Field>
            {form.notify.dailyReport && (
              <Field
                label="日报发送时间"
                error={errorOf('dailyReportTime')}
                hint="每日数据日报的发送时间（北京时间），默认 10:00；修改保存后立即生效"
              >
                <Input
                  type="time"
                  value={form.dailyReportTime}
                  onChange={(event) => setForm({ ...form, dailyReportTime: event.target.value })}
                />
              </Field>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="群 OpenID"
                error={errorOf('targets')}
                hint="群聊场景推送目标：可手动填写，或从下方已捕获的群中选择"
              >
                <Input
                  value={form.groupOpenId}
                  maxLength={64}
                  onChange={(event) => setForm({ ...form, groupOpenId: event.target.value })}
                  placeholder="例如 5D6xxxxxxxxxxxxxxxx"
                />
                {boundGroups.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {boundGroups.map((group) => {
                      const active = form.groupOpenId === group.groupOpenId;
                      return (
                        <button
                          key={group.groupOpenId}
                          type="button"
                          title={group.groupOpenId}
                          onClick={() => setForm({ ...form, groupOpenId: group.groupOpenId })}
                          className={`rounded-full border px-2.5 py-1 text-[11px] transition ${
                            active
                              ? 'border-amber/70 bg-amber/10 text-ink'
                              : 'border-white/10 bg-white/[0.04] text-muted hover:border-white/25 hover:text-ink'
                          }`}
                        >
                          {group.name ?? '未命名群'}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="mt-2 text-[11px] text-muted/80">
                    暂无已捕获的群：机器人被拉入群或在群内被 @ 后会自动出现在这里（见下方粉丝群推送区）
                  </p>
                )}
              </Field>
              <Field label="频道子频道 ID" hint="频道场景推送目标（文字子频道 channel_id），与群 OpenID 至少填一个">
                <div className="flex items-center gap-2">
                  <Input
                    value={form.channelId}
                    maxLength={64}
                    onChange={(event) => setForm({ ...form, channelId: event.target.value })}
                    placeholder="例如 123456"
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    loading={loadingGuilds}
                    onClick={toggleGuildPicker}
                  >
                    从频道选择
                  </Button>
                </div>
                {pickerOpen ? (
                  <div className="mt-2 space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
                    <Select value={guildId} onChange={(event) => onPickGuild(event.target.value)}>
                      <option value="">选择机器人所在频道</option>
                      {guilds.map((guild) => (
                        <option key={guild.id} value={guild.id}>
                          {guild.name || guild.id}
                        </option>
                      ))}
                    </Select>
                    <Select
                      value={channelPick}
                      disabled={!guildId || loadingChannels}
                      onChange={(event) => setChannelPick(event.target.value)}
                    >
                      <option value="">
                        {guildId ? (loadingChannels ? '子频道加载中…' : '选择文字子频道') : '请先选择频道'}
                      </option>
                      {channels.map((channel) => (
                        <option key={channel.id} value={channel.id}>
                          {channel.name || channel.id}
                        </option>
                      ))}
                    </Select>
                    {pickerError ? <p className="text-xs text-coral">{pickerError}</p> : null}
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setPickerOpen(false)}>
                        取消
                      </Button>
                      <Button variant="primary" size="sm" disabled={!channelPick} onClick={confirmChannel}>
                        填入
                      </Button>
                    </div>
                  </div>
                ) : null}
              </Field>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
              通过 QQ 官方开放平台 API v2（api.bot.qq.com）发送主动消息：群主动消息受平台频控（未开启「机器人主动发言」的群会发送失败），频道发送要求机器人保持 WebSocket 在线。提醒为 best-effort，失败仅记录日志，不影响投稿提交。
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-white/10 pt-4">
              <Button
                variant="ghost"
                size="sm"
                disabled={testingType !== null || saving}
                icon={
                  testingType ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SendHorizonal className="h-3.5 w-3.5" />
                }
                onClick={() => void sendTest()}
              >
                {testingType ? '发送中…' : '测试推送'}
              </Button>
              {saveButton}
            </div>
          </Card>

          {/* 区块三：粉丝群上新推送（新粉丝群/新站点审核通过后推送到勾选的粉丝群） */}
          <Card className="space-y-6 p-5 sm:p-6">
            <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
              <Megaphone className="h-4 w-4 text-amber" />
              粉丝群推送
            </p>
            <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
              <p>
                机器人被拉入群或在群内被 @ 后会通过 WebSocket 实时出现在列表（首次捕获会收到确认回复），无需配置回调地址；也可手动录入 OpenID。
              </p>
              <p>
                QQ 群主动消息每群每月约 4 条（非白名单机器人），批量审核会聚合为一条推送以节省额度。
              </p>
            </div>
            {renderWSStatus()}
            <Field
              label="推送类型"
              hint="新粉丝群/新站点审核通过后推送到下方勾选「上新推送」的粉丝群；开关修改后需保存生效"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                {FAN_NOTIFY_TYPES.map(renderNotifyCard)}
              </div>
            </Field>
            <Field
              label="测试目标群 OpenID"
              hint="可选：填写后上方两类测试推送仅发给该群（不改动勾选状态）；留空则发给所有勾选「上新推送」的群"
            >
              <Input
                value={fanTestOpenId}
                maxLength={128}
                onChange={(event) => setFanTestOpenId(event.target.value)}
                placeholder="例如 5D6xxxxxxxxxxxxxxxx"
              />
            </Field>
            <div className="flex items-center justify-end border-t border-white/10 pt-4">
              {saveButton}
            </div>

            <div className="space-y-3 border-t border-white/10 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-ink">粉丝群列表</p>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={groupsLoading}
                  icon={
                    groupsLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )
                  }
                  onClick={() => {
                    void fetchBoundGroups();
                    void fetchWSStatus();
                  }}
                >
                  刷新
                </Button>
              </div>
              {groupsLoading ? (
                <div className="flex items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] px-4 py-8 text-sm text-muted">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 群列表加载中…
                </div>
              ) : groupsFailed ? (
                <div className="flex items-center justify-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-8 text-sm text-muted">
                  群列表加载失败
                  <Button variant="ghost" size="sm" onClick={() => void fetchBoundGroups()}>
                    重试
                  </Button>
                </div>
              ) : boundGroups.length > 0 ? (
                <div className="overflow-hidden rounded-xl border border-white/10">
                  <div className="hidden grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_5.5rem_8.5rem_5rem_3.5rem] gap-3 border-b border-white/10 bg-white/[0.03] px-4 py-2.5 text-[11px] uppercase tracking-[0.16em] text-muted/70 lg:grid">
                    <span>群名</span>
                    <span>OpenID</span>
                    <span>来源</span>
                    <span>最近活跃</span>
                    <span className="text-center">上新推送</span>
                    <span className="text-right">操作</span>
                  </div>
                  <div className="divide-y divide-white/8">
                    {boundGroups.map((group) => (
                      <div
                        key={group.groupOpenId}
                        className="grid gap-2 px-4 py-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_5.5rem_8.5rem_5rem_3.5rem] lg:items-center lg:gap-3"
                      >
                        <span className="truncate text-sm font-medium text-ink">
                          {group.name ?? '未命名群'}
                        </span>
                        <code className="truncate rounded-md border border-white/8 bg-white/[0.03] px-2 py-0.5 text-[11px] text-muted">
                          {group.groupOpenId}
                        </code>
                        <span className="text-xs text-muted">
                          {GROUP_SOURCE_LABELS[group.source] ?? group.source}
                        </span>
                        <span className="text-xs text-muted">{formatDateTime(group.lastSeenAt)}</span>
                        <label className="flex items-center gap-1.5 text-xs text-muted lg:justify-center">
                          <input
                            type="checkbox"
                            checked={group.fanPushEnabled}
                            disabled={patchingId !== null}
                            onChange={() => void toggleFanPush(group)}
                            className="h-4 w-4 accent-amber"
                            aria-label={`勾选 ${group.name ?? group.groupOpenId} 的上新推送`}
                          />
                          <span className="lg:hidden">上新推送</span>
                        </label>
                        <div className="flex items-center lg:justify-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Trash2 className="h-3.5 w-3.5" />}
                            onClick={() => setDeleting(group)}
                            aria-label="删除群记录"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-8 text-center text-xs leading-relaxed text-muted">
                  暂无已捕获的群：机器人被拉入群或在群内被 @ 后会自动出现在这里，也可在下方手动录入 OpenID。
                </div>
              )}
            </div>

            <div className="space-y-3 border-t border-white/10 pt-4">
              <p className="text-xs font-bold text-ink">手动录入群</p>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto]">
                <Field label="群 OpenID" required error={manualError || undefined}>
                  <Input
                    value={manualOpenId}
                    maxLength={64}
                    onChange={(event) => setManualOpenId(event.target.value)}
                    placeholder="例如 5D6xxxxxxxxxxxxxxxx"
                  />
                </Field>
                <Field label="群名" hint="可选，仅用于后台展示">
                  <Input
                    value={manualName}
                    maxLength={60}
                    onChange={(event) => setManualName(event.target.value)}
                    placeholder="例如 粉丝一群"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mb-0.5"
                    loading={manualSaving}
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => void submitManualGroup()}
                  >
                    录入
                  </Button>
                </div>
              </div>
              <p className="text-[11px] leading-relaxed text-muted/80">
                已存在的群仅补充群名，不会改动「上新推送」勾选；录入后请在上方列表勾选开启推送。
              </p>
            </div>
          </Card>
        </>
      )}

      <Modal
        open={Boolean(deleting)}
        onClose={() => {
          if (!deletingBusy) setDeleting(null);
        }}
        size="sm"
        eyebrow="Confirm Removal"
        title="删除这条群记录？"
        description="删除后该群不再出现在列表与推送目标中；机器人仍在群内时，重新 @ 一次会再次捕获。"
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={deletingBusy} onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button variant="danger" loading={deletingBusy} onClick={() => void confirmDelete()}>
              确认删除
            </Button>
          </div>
        }
      >
        {deleting ? (
          <div className="rounded-xl border border-coral/30 bg-coral/[0.08] px-4 py-3">
            <p className="text-sm font-medium text-ink">{deleting.name ?? '未命名群'}</p>
            <p className="mt-0.5 break-all text-xs text-muted">{deleting.groupOpenId}</p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}