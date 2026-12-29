import { useCallback, useEffect, useState } from 'react';
import { Loader2, Save, ShieldCheck, ShieldOff } from 'lucide-react';
import { ApiError, api } from '../../lib/api';
import { clearMetaCache } from '../../lib/meta';
import Button from '../../components/Button';
import Card from '../../components/Card';
import { Field, Input } from '../../components/Field';
import { useToast } from '../../components/Toast';

// ─── 数据结构 ───────────────────────────────────────────────────────────────

type SceneKey = 'login' | 'register' | 'email' | 'creator' | 'submission' | 'comment';

interface TurnstileSettingsData {
  enabled: boolean;
  configured: boolean;
  hostname: string;
  sitekey: string;
  scenes: SceneKey[];
}

const SETTINGS_PATH = '/api/admin/settings/turnstile';

const SCENES: { key: SceneKey; label: string; description: string }[] = [
  { key: 'login', label: '登录保护', description: '同一账号连续失败 3 次后要求验证，防撞库' },
  { key: 'register', label: '注册', description: '新用户注册时必须完成人机验证' },
  { key: 'email', label: '邮箱验证码', description: '发码与找回密码前先验证，防邮件轰炸' },
  { key: 'creator', label: '创作者认证', description: '提交认证申请时必须完成人机验证' },
  { key: 'submission', label: '投稿', description: '提交投稿与重新提交时必须完成人机验证' },
  { key: 'comment', label: '评论', description: '同一账号每分钟第 4 条评论起要求验证' },
];

// ─── 组件 ───────────────────────────────────────────────────────────────────

export function TurnstileSettings() {
  const toast = useToast();
  const [config, setConfig] = useState<TurnstileSettingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState('');

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      setConfig(await api.get<TurnstileSettingsData>(SETTINGS_PATH));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  const save = useCallback(async () => {
    if (!config || saving) return;
    setSaving(true);
    try {
      const next = await api.put<TurnstileSettingsData>(SETTINGS_PATH, {
        enabled: config.enabled,
        hostname: config.hostname,
        sitekey: config.sitekey,
        secret,
        scenes: config.scenes,
      });
      setConfig(next);
      setSecret('');
      clearMetaCache();
      toast.success('人机验证设置已保存并生效');
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [config, saving, secret, toast]);

  if (loading) {
    return (
      <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 人机验证设置加载中…
      </Card>
    );
  }
  if (failed || !config) {
    return (
      <Card className="flex items-center justify-center gap-3 px-4 py-10 text-sm text-muted">
        人机验证设置加载失败
        <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
          重试
        </Button>
      </Card>
    );
  }

  const missingKeys = !config.sitekey || (!config.configured && !secret);

  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
        <ShieldCheck className="h-4 w-4 text-amber" />
        Cloudflare Turnstile 人机验证
      </p>
      <Field
        label="人机验证开关"
        hint={
          config.enabled
            ? '勾选的场景会在服务端强制校验 Cloudflare 验证令牌；保存后立即生效'
            : '未开启时所有接口行为不变；密钥可先保存，随时开启'
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {([true, false] as const).map((value) => {
            const active = config.enabled === value;
            const open = value === true;
            return (
              <button
                key={String(value)}
                type="button"
                onClick={() => setConfig({ ...config, enabled: value })}
                className={`flex flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left transition ${
                  active
                    ? open
                      ? 'border-emerald-400/70 bg-emerald-400/10'
                      : 'border-red-400/70 bg-red-400/10'
                    : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                }`}
              >
                <span className="flex w-full items-center gap-2 text-sm font-extrabold text-ink">
                  {open ? (
                    <ShieldCheck className={`h-4 w-4 ${active ? 'text-emerald-400' : 'text-muted'}`} />
                  ) : (
                    <ShieldOff className={`h-4 w-4 ${active ? 'text-red-400' : 'text-muted'}`} />
                  )}
                  {open ? '启用人机验证' : '停用人机验证'}
                </span>
                <span className="text-[11px] leading-snug text-muted">
                  {open
                    ? '在勾选的场景弹出 Cloudflare 验证框（日常推荐状态）'
                    : '关闭全部场景的验证，密钥配置保留，随时可重新开启'}
                </span>
              </button>
            );
          })}
        </div>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="站点主机名" hint="Cloudflare Turnstile 控制台中绑定的主机名，不含协议和端口">
          <Input
            value={config.hostname}
            onChange={(event) => setConfig({ ...config, hostname: event.target.value.trim() })}
            placeholder="ccspace.chikuu.top"
          />
        </Field>
        <Field label="Site Key" hint="公开密钥，展示在前端验证框中">
          <Input
            value={config.sitekey}
            onChange={(event) => setConfig({ ...config, sitekey: event.target.value.trim() })}
            placeholder="0x4AAAA..."
          />
        </Field>
      </div>
      <Field
        label="Secret Key"
        hint={config.configured ? '已配置；修改其他设置时留空即保留原值，如需轮换请填入新密钥' : '服务端校验用密钥，仅保存在数据库，不会回显'}
      >
        <Input
          type="password"
          autoComplete="off"
          value={secret}
          onChange={(event) => setSecret(event.target.value.trim())}
          placeholder={config.configured ? '留空保留原值' : '0x4AAAA...'}
        />
      </Field>
      <Field label="验证场景" hint="仅勾选的场景会触发人机验证，其余接口不受影响">
        <div className="grid gap-3 sm:grid-cols-2">
          {SCENES.map((scene) => {
            const active = config.scenes.includes(scene.key);
            const toggle = () =>
              setConfig({
                ...config,
                scenes: active
                  ? config.scenes.filter((key) => key !== scene.key)
                  : [...config.scenes, scene.key],
              });
            return (
              <button
                key={scene.key}
                type="button"
                onClick={toggle}
                aria-pressed={active}
                className={`flex flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left transition ${
                  active
                    ? 'border-amber/70 bg-amber/10'
                    : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                }`}
              >
                <span className={`flex w-full items-center gap-2 text-sm font-extrabold ${active ? 'text-amber' : 'text-ink'}`}>
                  <ShieldCheck className={`h-4 w-4 ${active ? 'text-amber' : 'text-muted'}`} />
                  {scene.label}
                </span>
                <span className="text-[11px] leading-snug text-muted">{scene.description}</span>
              </button>
            );
          })}
        </div>
      </Field>
      {config.enabled && missingKeys ? (
        <p className="text-xs leading-relaxed text-red-400">
          启用前请完整填写 Site Key 与 Secret Key（Secret Key 已配置时可留空），否则保存会被拒绝。
        </p>
      ) : null}
      <div className="flex items-center justify-end border-t border-white/10 pt-4">
        <Button
          variant="primary"
          size="sm"
          disabled={saving}
          icon={saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          onClick={() => void save()}
        >
          {saving ? '保存中…' : '保存设置'}
        </Button>
      </div>
    </Card>
  );
}
