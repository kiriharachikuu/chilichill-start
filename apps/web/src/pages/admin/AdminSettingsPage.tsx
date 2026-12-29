import { useCallback, useEffect, useState } from 'react';
import {
  BellRing,
  Cloud,
  CloudCog,
  HardDrive,
  HeartHandshake,
  LayoutPanelTop,
  Loader2,
  Mail,
  RotateCcw,
  Save,
  ShieldCheck,
  UserRoundPlus,
  UserRoundX,
  Wrench,
  Globe,
} from 'lucide-react';
import {
  HOME_HERO_FALLBACK,
  HOME_HERO_HTML_SAMPLE,
  HOME_HERO_LAYOUTS,
  HOME_HERO_LAYOUT_LABELS,
  HOME_HERO_TEMPLATES,
  MAIL_SECRET_KEEP,
  STORAGE_MODES,
  STORAGE_MODE_LABELS,
  STORAGE_SECRET_KEEP,
  type HomeHeroLayout,
  type HomeHeroSettings,
  type MailSettings,
  type MaintenanceSettings,
  type NotificationSettings,
  type RegistrationSettings,
  type SiteSettings,
  type StorageMode,
  type StorageSettings,
} from '@spaceport/shared';
import { ApiError, api } from '../../lib/api';
import { clearMetaCache } from '../../lib/meta';
import Button from '../../components/Button';
import Card from '../../components/Card';
import { Field, Input, Textarea } from '../../components/Field';
import ImageUploader from '../../components/ImageUploader';
import SectionHeading from '../../components/SectionHeading';
import { useToast } from '../../components/Toast';
import { TurnstileSettings } from './TurnstileSettings';

const MODE_META: Record<StorageMode, { icon: typeof HardDrive; hint: string }> = {
  local: { icon: HardDrive, hint: '图片保存在服务器本地磁盘，适合小型部署，无需额外配置' },
  cos: { icon: Cloud, hint: '上传至腾讯云对象存储 COS，适合大流量图床场景' },
  oss: { icon: CloudCog, hint: '上传至阿里云对象存储 OSS，适合大流量图床场景' },
};

interface CosForm {
  secretId: string;
  secretKey: string;
  bucket: string;
  region: string;
  baseUrl: string;
}

interface OssForm {
  accessKeyId: string;
  accessKeySecret: string;
  bucket: string;
  region: string;
  endpoint: string;
  baseUrl: string;
}

const EMPTY_COS: CosForm = { secretId: '', secretKey: '', bucket: '', region: '', baseUrl: '' };
const EMPTY_OSS: OssForm = {
  accessKeyId: '',
  accessKeySecret: '',
  bucket: '',
  region: '',
  endpoint: '',
  baseUrl: '',
};

const SECRET_PLACEHOLDER = '已配置，留空表示保留现有密钥';

// 系统设置：存储模式切换与云存储参数配置，保存后即时生效
export default function AdminSettingsPage() {
  const toast = useToast();
  const [mode, setMode] = useState<StorageMode>('local');
  const [cos, setCos] = useState<CosForm>(EMPTY_COS);
  const [oss, setOss] = useState<OssForm>(EMPTY_OSS);
  const [hasCosSecret, setHasCosSecret] = useState(false);
  const [hasOssSecret, setHasOssSecret] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: StorageSettings }>('/api/admin/settings/storage');
      const item = res.item;
      setMode(item.mode);
      setHasCosSecret(Boolean(item.cos?.secretId && item.cos.secretKey));
      setHasOssSecret(Boolean(item.oss?.accessKeyId && item.oss.accessKeySecret));
      if (item.cos) {
        setCos({
          secretId: item.cos.secretId === STORAGE_SECRET_KEEP ? '' : item.cos.secretId,
          secretKey: item.cos.secretKey === STORAGE_SECRET_KEEP ? '' : item.cos.secretKey,
          bucket: item.cos.bucket,
          region: item.cos.region,
          baseUrl: item.cos.baseUrl ?? '',
        });
      }
      if (item.oss) {
        setOss({
          accessKeyId: item.oss.accessKeyId === STORAGE_SECRET_KEEP ? '' : item.oss.accessKeyId,
          accessKeySecret: item.oss.accessKeySecret === STORAGE_SECRET_KEEP ? '' : item.oss.accessKeySecret,
          bucket: item.oss.bucket,
          region: item.oss.region,
          endpoint: item.oss.endpoint ?? '',
          baseUrl: item.oss.baseUrl ?? '',
        });
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  const validate = useCallback((): boolean => {
    const next: Record<string, string> = {};
    if (mode === 'cos') {
      if (!cos.secretId.trim() && !hasCosSecret) next['cos.secretId'] = 'SecretId 不能为空';
      if (!cos.secretKey.trim() && !hasCosSecret) next['cos.secretKey'] = 'SecretKey 不能为空';
      if (!cos.bucket.trim()) next['cos.bucket'] = 'Bucket 不能为空';
      if (!cos.region.trim()) next['cos.region'] = '地域不能为空，例如 ap-guangzhou';
    }
    if (mode === 'oss') {
      if (!oss.accessKeyId.trim() && !hasOssSecret) next['oss.accessKeyId'] = 'AccessKeyId 不能为空';
      if (!oss.accessKeySecret.trim() && !hasOssSecret) next['oss.accessKeySecret'] = 'AccessKeySecret 不能为空';
      if (!oss.bucket.trim()) next['oss.bucket'] = 'Bucket 不能为空';
      if (!oss.region.trim()) next['oss.region'] = '地域不能为空，例如 oss-cn-hangzhou 或 cn-hangzhou';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [mode, cos, oss, hasCosSecret, hasOssSecret]);

  const save = useCallback(async () => {
    if (saving) return;
    if (!validate()) return;
    setSaving(true);
    try {
      const secretOf = (value: string, exists: boolean) =>
        value.trim() ? value.trim() : exists ? STORAGE_SECRET_KEEP : '';
      await api.put<{ item: StorageSettings }>('/api/admin/settings/storage', {
        mode,
        cos:
          mode === 'cos'
            ? {
                secretId: secretOf(cos.secretId, hasCosSecret),
                secretKey: secretOf(cos.secretKey, hasCosSecret),
                bucket: cos.bucket.trim(),
                region: cos.region.trim(),
                baseUrl: cos.baseUrl.trim() || null,
              }
            : null,
        oss:
          mode === 'oss'
            ? {
                accessKeyId: secretOf(oss.accessKeyId, hasOssSecret),
                accessKeySecret: secretOf(oss.accessKeySecret, hasOssSecret),
                bucket: oss.bucket.trim(),
                region: oss.region.trim(),
                endpoint: oss.endpoint.trim() || null,
                baseUrl: oss.baseUrl.trim() || null,
              }
            : null,
      });
      toast.success('存储配置已保存并生效');
      void fetchSettings();
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [saving, validate, mode, cos, oss, hasCosSecret, hasOssSecret, toast, fetchSettings]);

  const errorOf = (key: string) => errors[key];

  return (
    <div className="space-y-6">
      <SectionHeading
        eyebrow="Settings"
        title="系统设置"
        description="配置站点信息、存储方式、注册流程与邮件发送参数；保存后即时生效"
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void fetchSettings()}
            disabled={loading}
          >
            刷新
          </Button>
        }
      />

      {loading ? (
        <Card className="flex items-center justify-center px-4 py-16 text-sm text-muted">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 加载中…
        </Card>
      ) : failed ? (
        <Card className="px-4 py-16 text-center text-sm text-muted">
          设置加载失败，请点击「刷新」重试
        </Card>
      ) : (
        <Card className="space-y-6 p-5 sm:p-6">
          <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
            <HardDrive className="h-4 w-4 text-amber" />
            存储设置
          </p>
          <Field label="存储模式" hint="切换后立即生效，已有图片链接不受影响">
            <div className="grid gap-3 sm:grid-cols-3">
              {STORAGE_MODES.map((value) => {
                const meta = MODE_META[value];
                const Icon = meta.icon;
                const active = mode === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setMode(value)}
                    className={`flex flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left transition ${
                      active
                        ? 'border-amber/70 bg-amber/10'
                        : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                    }`}
                  >
                    <span className="flex w-full items-center gap-2 text-sm font-extrabold text-ink">
                      <Icon className={`h-4 w-4 ${active ? 'text-amber' : 'text-muted'}`} />
                      {STORAGE_MODE_LABELS[value]}
                    </span>
                    <span className="text-[11px] leading-snug text-muted">{meta.hint}</span>
                  </button>
                );
              })}
            </div>
          </Field>

          {mode === 'cos' ? (
            <div className="space-y-4 rounded-xl border border-white/10 bg-white/[0.03] p-4">
              <p className="flex items-center gap-2 text-xs font-bold text-ink">
                <ShieldCheck className="h-3.5 w-3.5 text-amber" />
                腾讯云 COS 参数
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="SecretId" required error={errorOf('cos.secretId')}>
                  <Input
                    value={cos.secretId}
                    onChange={(event) => setCos({ ...cos, secretId: event.target.value })}
                    placeholder={hasCosSecret ? SECRET_PLACEHOLDER : 'AKIDxxxxxxxx'}
                  />
                </Field>
                <Field label="SecretKey" required error={errorOf('cos.secretKey')}>
                  <Input
                    type="password"
                    value={cos.secretKey}
                    onChange={(event) => setCos({ ...cos, secretKey: event.target.value })}
                    placeholder={hasCosSecret ? SECRET_PLACEHOLDER : '请输入 SecretKey'}
                  />
                </Field>
                <Field label="Bucket" required error={errorOf('cos.bucket')}>
                  <Input
                    value={cos.bucket}
                    onChange={(event) => setCos({ ...cos, bucket: event.target.value })}
                    placeholder="例如 chilichill-1250000000"
                  />
                </Field>
                <Field label="地域 Region" required error={errorOf('cos.region')}>
                  <Input
                    value={cos.region}
                    onChange={(event) => setCos({ ...cos, region: event.target.value })}
                    placeholder="例如 ap-guangzhou"
                  />
                </Field>
                <Field label="自定义访问域名" hint="可选，配置了 CDN 或自定义域名时填写">
                  <Input
                    value={cos.baseUrl}
                    onChange={(event) => setCos({ ...cos, baseUrl: event.target.value })}
                    placeholder="例如 https://img.example.com"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {mode === 'oss' ? (
            <div className="space-y-4 rounded-xl border border-white/10 bg-white/[0.03] p-4">
              <p className="flex items-center gap-2 text-xs font-bold text-ink">
                <ShieldCheck className="h-3.5 w-3.5 text-amber" />
                阿里云 OSS 参数
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="AccessKeyId" required error={errorOf('oss.accessKeyId')}>
                  <Input
                    value={oss.accessKeyId}
                    onChange={(event) => setOss({ ...oss, accessKeyId: event.target.value })}
                    placeholder={hasOssSecret ? SECRET_PLACEHOLDER : 'LTAIxxxxxxxx'}
                  />
                </Field>
                <Field label="AccessKeySecret" required error={errorOf('oss.accessKeySecret')}>
                  <Input
                    type="password"
                    value={oss.accessKeySecret}
                    onChange={(event) => setOss({ ...oss, accessKeySecret: event.target.value })}
                    placeholder={hasOssSecret ? SECRET_PLACEHOLDER : '请输入 AccessKeySecret'}
                  />
                </Field>
                <Field label="Bucket" required error={errorOf('oss.bucket')}>
                  <Input
                    value={oss.bucket}
                    onChange={(event) => setOss({ ...oss, bucket: event.target.value })}
                    placeholder="例如 chilichill"
                  />
                </Field>
                <Field label="地域 Region" required error={errorOf('oss.region')}>
                  <Input
                    value={oss.region}
                    onChange={(event) => setOss({ ...oss, region: event.target.value })}
                    placeholder="例如 cn-hangzhou 或 oss-cn-hangzhou"
                  />
                </Field>
                <Field label="Endpoint" hint="可选，例如 oss-cn-hangzhou.aliyuncs.com">
                  <Input
                    value={oss.endpoint}
                    onChange={(event) => setOss({ ...oss, endpoint: event.target.value })}
                    placeholder="留空则按地域自动推导"
                  />
                </Field>
                <Field label="自定义访问域名" hint="可选，配置了 CDN 或自定义域名时填写">
                  <Input
                    value={oss.baseUrl}
                    onChange={(event) => setOss({ ...oss, baseUrl: event.target.value })}
                    placeholder="例如 https://img.example.com"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {mode === 'local' ? (
            <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
              本地存储无需额外参数，图片将保存到服务器的 uploads 目录并通过 /uploads 路径访问。
            </div>
          ) : null}

          <div className="flex items-center justify-end border-t border-white/10 pt-4">
            <Button
              variant="primary"
              size="sm"
              disabled={saving}
              icon={saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存配置'}
            </Button>
          </div>
        </Card>
      )}

      {/* 注册与邮件设置卡片独立加载，与上方存储设置互不影响 */}
      <HeroSettingsCard />
      <SiteSettingsCard />
      <TurnstileSettings />
      <RegistrationSettingsCard />
      <MaintenanceSettingsCard />
      <MailSettingsCard />
      <NotificationSettingsCard />
    </div>
  );
}

const EMAIL_PATTERN_SITE = /^\S+@\S+\.\S+$/;

interface SiteForm {
  icpNumber: string;
  contactEmail: string;
  sponsorNote: string;
  sponsorImages: string[];
}

const EMPTY_SITE: SiteForm = { icpNumber: '', contactEmail: '', sponsorNote: '', sponsorImages: [] };

// 站点信息：About 页展示的备案号、联系邮箱与赞助支持（多张赞助图片），留空不展示
function SiteSettingsCard() {
  const toast = useToast();
  const [form, setForm] = useState<SiteForm>(EMPTY_SITE);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: SiteSettings }>('/api/admin/settings/site');
      const item = res.item;
      setForm({
        icpNumber: item.icpNumber ?? '',
        contactEmail: item.contactEmail ?? '',
        sponsorNote: item.sponsorNote ?? '',
        sponsorImages: item.sponsorImages ?? [],
      });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  const validate = useCallback((): boolean => {
    const next: Record<string, string> = {};
    if (form.contactEmail.trim() && !EMAIL_PATTERN_SITE.test(form.contactEmail.trim())) {
      next['contactEmail'] = '联系邮箱格式不正确';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [form]);

  const save = useCallback(async () => {
    if (saving) return;
    if (!validate()) return;
    setSaving(true);
    try {
      await api.put<{ item: SiteSettings }>('/api/admin/settings/site', {
        icpNumber: form.icpNumber.trim(),
        contactEmail: form.contactEmail.trim(),
        sponsorNote: form.sponsorNote.trim(),
        sponsorImages: form.sponsorImages.filter((url) => url.trim().length > 0),
      });
      clearMetaCache();
      toast.success('站点信息已保存并生效');
      void fetchSettings();
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [saving, validate, form, toast, fetchSettings]);

  const errorOf = (key: string) => errors[key];

  if (loading) {
    return (
      <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 站点信息加载中…
      </Card>
    );
  }
  if (failed) {
    return (
      <Card className="flex items-center justify-center gap-3 px-4 py-10 text-sm text-muted">
        站点信息加载失败
        <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
          重试
        </Button>
      </Card>
    );
  }
  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
        <Globe className="h-4 w-4 text-amber" />
        站点信息
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="ICP 备案号" hint="例如 粤ICP备XXXXXXXX号；留空则 About 页不展示备案链接">
          <Input
            value={form.icpNumber}
            maxLength={60}
            onChange={(event) => setForm({ ...form, icpNumber: event.target.value })}
            placeholder="粤ICP备2024000000号"
          />
        </Field>
        <Field label="联系邮箱" error={errorOf('contactEmail')} hint="展示在 About 页「加入维护」板块；留空不展示">
          <Input
            value={form.contactEmail}
            maxLength={200}
            onChange={(event) => setForm({ ...form, contactEmail: event.target.value })}
            placeholder="admin@example.com"
          />
        </Field>
      </div>
      <Field label="赞助说明" hint="展示在 About 页「赞助支持」板块，最多 200 字；留空不展示该板块">
        <Textarea
          rows={3}
          value={form.sponsorNote}
          maxLength={200}
          onChange={(event) => setForm({ ...form, sponsorNote: event.target.value })}
          placeholder="例如：服务器与域名维护需要成本，若本站对你有帮助，欢迎请运营团队喝杯奶茶～"
        />
      </Field>
      <Field
        label={`赞助图片（${form.sponsorImages.length}/10）`}
        hint="最多 10 张，支持 png / jpg / jpeg / webp，单张不超过 5MB；上传后在 About 页「赞助支持」板块展示，访客可点击放大"
      >
        <div className="flex flex-wrap gap-4">
          {form.sponsorImages.map((url, index) => (
            <ImageUploader
              key={`${index}-${url}`}
              variant="square"
              label={`图片 ${index + 1}`}
              hint=""
              value={url}
              onChange={(next) =>
                setForm((prev) => {
                  const images = [...prev.sponsorImages];
                  // 更换为空表示移除该张，其余保持顺序不变
                  if (next) {
                    images[index] = next;
                  } else {
                    images.splice(index, 1);
                  }
                  return { ...prev, sponsorImages: images };
                })
              }
            />
          ))}
          {form.sponsorImages.length < 10 ? (
            <ImageUploader
              variant="square"
              label="添加图片"
              hint=""
              value={null}
              onChange={(url) => {
                if (url) {
                  setForm((prev) => ({ ...prev, sponsorImages: [...prev.sponsorImages, url] }));
                }
              }}
            />
          ) : null}
        </div>
      </Field>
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

interface HeroForm {
  badge: string;
  title: string;
  subtitle: string;
  ctaText: string;
  secondaryText: string;
  secondaryLink: string;
  backgroundUrl: string;
  overlayOpacity: number;
  layout: HomeHeroLayout;
  htmlCode: string;
}

const EMPTY_HERO: HeroForm = {
  badge: '',
  title: '',
  subtitle: '',
  ctaText: '',
  secondaryText: '',
  secondaryLink: '',
  backgroundUrl: '',
  overlayOpacity: HOME_HERO_FALLBACK.overlayOpacity,
  layout: 'center',
  htmlCode: '',
};

const HERO_LAYOUT_HINTS: Record<HomeHeroLayout, string> = {
  center: '徽章、标题、按钮全部居中，经典大屏样式',
  left: '内容靠左排版，更有杂志海报感',
  minimal: '隐藏徽章与装饰条，标题更轻，干净克制',
  custom: '用 HTML 代码完全自定义首屏内容',
};

const isVideoUrl = (url: string) => /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url);

// 首页首屏内容：文案/按钮/背景后台可改，留空字段前台使用原始文案兜底
function HeroSettingsCard() {
  const toast = useToast();
  const [form, setForm] = useState<HeroForm>(EMPTY_HERO);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: HomeHeroSettings }>('/api/admin/settings/hero');
      const item = res.item;
      setForm({
        badge: item.badge ?? '',
        title: item.title ?? '',
        subtitle: item.subtitle ?? '',
        ctaText: item.ctaText ?? '',
        secondaryText: item.secondaryText ?? '',
        secondaryLink: item.secondaryLink ?? '',
        backgroundUrl: item.backgroundUrl ?? '',
        overlayOpacity: item.overlayOpacity,
        layout: item.layout,
        htmlCode: item.htmlCode ?? '',
      });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  const validate = useCallback((): boolean => {
    const next: Record<string, string> = {};
    if (Boolean(form.secondaryText.trim()) !== Boolean(form.secondaryLink.trim())) {
      next['secondary'] = '次按钮文案与链接需同时填写（或同时留空）';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [form]);

  const save = useCallback(async () => {
    if (saving) return;
    if (!validate()) return;
    setSaving(true);
    try {
      await api.put<{ item: HomeHeroSettings }>('/api/admin/settings/hero', {
        badge: form.badge.trim(),
        title: form.title.trim(),
        subtitle: form.subtitle.trim(),
        ctaText: form.ctaText.trim(),
        secondaryText: form.secondaryText.trim(),
        secondaryLink: form.secondaryLink.trim(),
        backgroundUrl: form.backgroundUrl.trim(),
        overlayOpacity: form.overlayOpacity,
        layout: form.layout,
        htmlCode: form.htmlCode.trim(),
      });
      clearMetaCache();
      toast.success('首页首屏内容已保存并生效');
      void fetchSettings();
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [saving, validate, form, toast, fetchSettings]);

  const previewUrl = form.backgroundUrl.trim() || HOME_HERO_FALLBACK.backgroundUrl;

  // 套用内容模板：只填充文案字段，背景/遮罩/布局保持不变，仍可微调后保存
  const applyTemplate = (template: (typeof HOME_HERO_TEMPLATES)[number]) => {
    setForm((prev) => ({ ...prev, ...template.values }));
    setErrors({});
    toast.info(`已套用模板「${template.name}」，可继续微调后保存`);
  };

  if (loading) {
    return (
      <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 首页首屏加载中…
      </Card>
    );
  }
  if (failed) {
    return (
      <Card className="flex items-center justify-center gap-3 px-4 py-10 text-sm text-muted">
        首页首屏加载失败
        <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
          重试
        </Button>
      </Card>
    );
  }
  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
        <LayoutPanelTop className="h-4 w-4 text-amber" />
        首页首屏
      </p>
      <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
        配置首页顶部大屏的文案、按钮与背景；任意字段留空即使用系统默认文案（输入框占位内容）。保存后前台刷新即生效。
      </div>
      {form.layout !== 'custom' ? (
        <Field label="内容模板" hint="一键填充下方文案字段（背景与布局不受影响），套用后可继续微调再保存">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {HOME_HERO_TEMPLATES.map((template) => (
              <button
                key={template.key}
                type="button"
                onClick={() => applyTemplate(template)}
                className="flex flex-col items-start gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3.5 text-left transition hover:border-amber/60 hover:bg-amber/10"
              >
                <span className="text-sm font-extrabold text-ink">{template.name}</span>
                <span className="text-[11px] leading-snug text-muted">{template.description}</span>
              </button>
            ))}
          </div>
        </Field>
      ) : null}
      <Field label="布局风格" hint="控制首屏内容的排版方式，保存后前台生效">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {HOME_HERO_LAYOUTS.map((value) => {
            const active = form.layout === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => setForm({ ...form, layout: value })}
                className={`flex flex-col items-start gap-1.5 rounded-xl border px-4 py-3.5 text-left transition ${
                  active
                    ? 'border-amber/70 bg-amber/10'
                    : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                }`}
              >
                <span className={`text-sm font-extrabold ${active ? 'text-amber' : 'text-ink'}`}>
                  {HOME_HERO_LAYOUT_LABELS[value]}
                </span>
                <span className="text-[11px] leading-snug text-muted">{HERO_LAYOUT_HINTS[value]}</span>
              </button>
            );
          })}
        </div>
      </Field>
      {form.layout === 'custom' ? (
        <Field
          label="HTML 代码"
          hint="替换首屏内容区（背景与遮罩仍生效，文案字段已隐藏）。只写内容，背景视频/图片请在「背景图片 / 视频 URL」填写，不要在 HTML 内嵌视频。样式请写内联 style，Tailwind 类不保证可用；支持 <script> 脚本（定时器在离开页面时自动清理）；留空则使用示例代码。仅管理员可编辑，请勿粘贴来路不明的代码。"
        >
          <div className="space-y-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setForm({ ...form, htmlCode: HOME_HERO_HTML_SAMPLE })}
            >
              填入示例代码
            </Button>
            <Textarea
              rows={12}
              value={form.htmlCode}
              maxLength={20000}
              onChange={(event) => setForm({ ...form, htmlCode: event.target.value })}
              placeholder={HOME_HERO_HTML_SAMPLE}
              className="font-mono text-xs leading-relaxed"
            />
          </div>
        </Field>
      ) : null}
      {form.layout !== 'custom' ? (
        <Field label="主标题" hint="访客打开网站第一眼看到的大字；回车换行（窄屏会自动合并为一行）">
          <Textarea
            rows={2}
            value={form.title}
            maxLength={120}
            onChange={(event) => setForm({ ...form, title: event.target.value })}
            placeholder={HOME_HERO_FALLBACK.title}
          />
        </Field>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        {form.layout !== 'custom' ? (
          <>
        <Field label="副标题" hint="可选，展示在主标题下方；留空不展示">
          <Input
            value={form.subtitle}
            maxLength={120}
            onChange={(event) => setForm({ ...form, subtitle: event.target.value })}
            placeholder="例如：你的同好，都在这里。"
          />
        </Field>
        <Field label="顶部标语徽章" hint="主标题上方的小字条">
          <Input
            value={form.badge}
            maxLength={60}
            onChange={(event) => setForm({ ...form, badge: event.target.value })}
            placeholder={HOME_HERO_FALLBACK.badge}
          />
        </Field>
        <Field label="主按钮文案" hint="点击行为固定：已登录进入群舱，未登录弹出登录框">
          <Input
            value={form.ctaText}
            maxLength={20}
            onChange={(event) => setForm({ ...form, ctaText: event.target.value })}
            placeholder={HOME_HERO_FALLBACK.ctaText}
          />
        </Field>
        <Field label="次按钮文案" error={errors['secondary']} hint="可选，与链接同时填写才展示">
          <Input
            value={form.secondaryText}
            maxLength={20}
            onChange={(event) => setForm({ ...form, secondaryText: event.target.value })}
            placeholder="例如：了解更多"
          />
        </Field>
        <Field label="次按钮链接" hint="站内路径（如 /about）或完整网址（新窗口打开）">
          <Input
            value={form.secondaryLink}
            maxLength={500}
            onChange={(event) => setForm({ ...form, secondaryLink: event.target.value })}
            placeholder="/about"
          />
        </Field>
          </>
        ) : null}
        <Field
          label="背景图片 / 视频 URL"
          hint="支持 jpg / png / webp 图片或 mp4 / webm 视频地址；留空使用默认宣传片。自定义 HTML 模式的背景也由此处提供"
        >
          <Input
            value={form.backgroundUrl}
            maxLength={1000}
            onChange={(event) => setForm({ ...form, backgroundUrl: event.target.value })}
            placeholder={HOME_HERO_FALLBACK.backgroundUrl}
          />
        </Field>
      </div>
      <Field label="背景预览" hint="预览不含遮罩效果">
        <div className="overflow-hidden rounded-xl border border-white/10">
          {isVideoUrl(previewUrl) ? (
            <video key={previewUrl} src={previewUrl} className="h-44 w-full object-cover" muted loop autoPlay playsInline />
          ) : (
            <img src={previewUrl} alt="首屏背景预览" className="h-44 w-full object-cover" />
          )}
        </div>
      </Field>
      <Field label={`遮罩不透明度：${form.overlayOpacity.toFixed(2)}`} hint="0 为完全透明，1 为纯黑；调低文字更难看清，建议 0.4 - 0.6">
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={form.overlayOpacity}
          onChange={(event) => setForm({ ...form, overlayOpacity: Number(event.target.value) })}
          className="w-full accent-amber"
        />
      </Field>
      <div className="flex items-center justify-end gap-2 border-t border-white/10 pt-4">
        <Button
          variant="ghost"
          size="sm"
          disabled={saving}
          icon={<RotateCcw className="h-3.5 w-3.5" />}
          onClick={() => setForm(EMPTY_HERO)}
        >
          恢复默认
        </Button>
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

// 注册设置：注册开关（开放/停止）+ 注册邮箱验证码开关
function RegistrationSettingsCard() {
  const toast = useToast();
  const [emailCodeRequired, setEmailCodeRequired] = useState(true);
  const [registrationClosed, setRegistrationClosed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: RegistrationSettings }>('/api/admin/settings/registration');
      setEmailCodeRequired(res.item.emailCodeRequired);
      setRegistrationClosed(res.item.registrationClosed);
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
    if (saving) return;
    setSaving(true);
    try {
      await api.put<{ item: RegistrationSettings }>('/api/admin/settings/registration', {
        emailCodeRequired,
        registrationClosed,
      });
      clearMetaCache();
      toast.success('注册设置已保存并生效');
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [saving, emailCodeRequired, registrationClosed, toast]);

  if (loading) {
    return (
      <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 注册设置加载中…
      </Card>
    );
  }
  if (failed) {
    return (
      <Card className="flex items-center justify-center gap-3 px-4 py-10 text-sm text-muted">
        注册设置加载失败
        <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
          重试
        </Button>
      </Card>
    );
  }
  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
        <UserRoundPlus className="h-4 w-4 text-amber" />
        注册设置
      </p>
      <Field label="注册开关" hint="停止后前台注册入口会提示未开放，已注册用户不受影响；保存后立即生效">
        <div className="grid gap-3 sm:grid-cols-2">
          {([false, true] as const).map((value) => {
            const active = registrationClosed === value;
            const open = value === false;
            return (
              <button
                key={String(value)}
                type="button"
                onClick={() => setRegistrationClosed(value)}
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
                    <UserRoundPlus className={`h-4 w-4 ${active ? 'text-emerald-400' : 'text-muted'}`} />
                  ) : (
                    <UserRoundX className={`h-4 w-4 ${active ? 'text-red-400' : 'text-muted'}`} />
                  )}
                  {open ? '开放注册' : '停止注册'}
                </span>
                <span className="text-[11px] leading-snug text-muted">
                  {open
                    ? '新用户可正常注册加入空间站（日常推荐状态）'
                    : '暂时关闭注册入口，适用于防刷、内测或活动期管控'}
                </span>
              </button>
            );
          })}
        </div>
      </Field>
      <Field label="注册邮箱验证码" hint="保存后立即生效，注册页会在下次打开时读取最新开关">
        <div className="grid gap-3 sm:grid-cols-2">
          {([true, false] as const).map((value) => {
            const active = emailCodeRequired === value;
            return (
              <button
                key={String(value)}
                type="button"
                onClick={() => setEmailCodeRequired(value)}
                className={`flex flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left transition ${
                  active ? 'border-amber/70 bg-amber/10' : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                }`}
              >
                <span className="flex w-full items-center gap-2 text-sm font-extrabold text-ink">
                  <ShieldCheck className={`h-4 w-4 ${active ? 'text-amber' : 'text-muted'}`} />
                  {value ? '需要验证码' : '无需验证码'}
                </span>
                <span className="text-[11px] leading-snug text-muted">
                  {value
                    ? '注册前先向邮箱发送 6 位验证码，防止恶意批量注册'
                    : '注册仅凭邮箱与密码，适合未配置邮件服务的部署'}
                </span>
              </button>
            );
          })}
        </div>
      </Field>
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

// 维护模式：开启后除管理员外全站展示维护页，后端停止向非管理员返回业务数据
function MaintenanceSettingsCard() {
  const toast = useToast();
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: MaintenanceSettings }>('/api/admin/settings/maintenance');
      setEnabled(res.item.enabled);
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
    if (saving) return;
    setSaving(true);
    try {
      await api.put<{ item: MaintenanceSettings }>('/api/admin/settings/maintenance', { enabled });
      clearMetaCache();
      toast.success(enabled ? '维护模式已开启并生效' : '维护模式已关闭，站点恢复正常访问');
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [saving, enabled, toast]);

  if (loading) {
    return (
      <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 维护模式加载中…
      </Card>
    );
  }
  if (failed) {
    return (
      <Card className="flex items-center justify-center gap-3 px-4 py-10 text-sm text-muted">
        维护模式加载失败
        <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
          重试
        </Button>
      </Card>
    );
  }
  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
        <Wrench className="h-4 w-4 text-amber" />
        维护模式
      </p>
      <Field label="站点状态" hint="保存后立即生效：开启时普通用户访问全站均为「维护中」，管理员不受影响">
        <div className="grid gap-3 sm:grid-cols-2">
          {([false, true] as const).map((value) => {
            const active = enabled === value;
            const maintenance = value === true;
            return (
              <button
                key={String(value)}
                type="button"
                onClick={() => setEnabled(value)}
                className={`flex flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left transition ${
                  active
                    ? maintenance
                      ? 'border-red-400/70 bg-red-400/10'
                      : 'border-emerald-400/70 bg-emerald-400/10'
                    : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                }`}
              >
                <span className="flex w-full items-center gap-2 text-sm font-extrabold text-ink">
                  {maintenance ? (
                    <Wrench className={`h-4 w-4 ${active ? 'text-red-400' : 'text-muted'}`} />
                  ) : (
                    <ShieldCheck className={`h-4 w-4 ${active ? 'text-emerald-400' : 'text-muted'}`} />
                  )}
                  {maintenance ? '维护模式' : '正常运行'}
                </span>
                <span className="text-[11px] leading-snug text-muted">
                  {maintenance
                    ? '全站对普通用户展示维护页，后端停止返回业务数据；管理员仍可正常访问与操作'
                    : '站点对所有人正常开放（日常推荐状态）'}
                </span>
              </button>
            );
          })}
        </div>
      </Field>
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

// 通知设置：审核结果邮件追发开关（站内通知恒发，不受此开关影响）
function NotificationSettingsCard() {
  const toast = useToast();
  const [reviewResultMailEnabled, setReviewResultMailEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: NotificationSettings }>('/api/admin/settings/notification');
      setReviewResultMailEnabled(res.item.reviewResultMailEnabled);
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
    if (saving) return;
    setSaving(true);
    try {
      await api.put<{ item: NotificationSettings }>('/api/admin/settings/notification', {
        reviewResultMailEnabled,
      });
      toast.success('通知设置已保存并生效');
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [saving, reviewResultMailEnabled, toast]);

  if (loading) {
    return (
      <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 通知设置加载中…
      </Card>
    );
  }
  if (failed) {
    return (
      <Card className="flex items-center justify-center gap-3 px-4 py-10 text-sm text-muted">
        通知设置加载失败
        <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
          重试
        </Button>
      </Card>
    );
  }
  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
        <BellRing className="h-4 w-4 text-amber" />
        通知设置
      </p>
      <Field
        label="审核结果邮件"
        hint="开启后审核通过/驳回将向投稿人追发结果邮件（需邮件服务已配置）；站内通知始终发送，不受此开关影响"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {([true, false] as const).map((value) => {
            const active = reviewResultMailEnabled === value;
            return (
              <button
                key={String(value)}
                type="button"
                onClick={() => setReviewResultMailEnabled(value)}
                className={`flex flex-col items-start gap-2 rounded-xl border px-4 py-3.5 text-left transition ${
                  active ? 'border-amber/70 bg-amber/10' : 'border-white/10 bg-white/[0.04] hover:border-white/25'
                }`}
              >
                <span className="flex w-full items-center gap-2 text-sm font-extrabold text-ink">
                  <ShieldCheck className={`h-4 w-4 ${active ? 'text-amber' : 'text-muted'}`} />
                  {value ? '追发结果邮件' : '仅站内通知'}
                </span>
                <span className="text-[11px] leading-snug text-muted">
                  {value
                    ? '审核通过/驳回时，除站内通知外再向投稿人邮箱发送一封结果邮件'
                    : '审核结果只发站内通知，不额外发送邮件（默认）'}
                </span>
              </button>
            );
          })}
        </div>
      </Field>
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

interface MailForm {
  apiKey: string;
  from: string;
  fromName: string;
  replyTo: string;
}

const EMPTY_MAIL: MailForm = { apiKey: '', from: '', fromName: '', replyTo: '' };
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;

// 邮件发送设置：数据库优先、环境变量兜底；API Key 保存后即时生效
function MailSettingsCard() {
  const toast = useToast();
  const [form, setForm] = useState<MailForm>(EMPTY_MAIL);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get<{ item: MailSettings }>('/api/admin/settings/mail');
      const item = res.item;
      setHasApiKey(item.apiKey === MAIL_SECRET_KEEP);
      setForm({
        apiKey: item.apiKey === MAIL_SECRET_KEEP ? '' : item.apiKey,
        from: item.from,
        fromName: item.fromName,
        replyTo: item.replyTo ?? '',
      });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  const validate = useCallback((): boolean => {
    const next: Record<string, string> = {};
    if (!form.apiKey.trim() && !hasApiKey) next['apiKey'] = 'Resend API Key 不能为空';
    if (!form.from.trim()) next['from'] = '发件地址不能为空';
    else if (!EMAIL_PATTERN.test(form.from.trim())) next['from'] = '发件地址必须是纯邮箱地址';
    if (!form.fromName.trim()) next['fromName'] = '发件人名称不能为空';
    if (form.replyTo.trim() && !EMAIL_PATTERN.test(form.replyTo.trim())) {
      next['replyTo'] = '回复地址必须是纯邮箱地址';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }, [form, hasApiKey]);

  const save = useCallback(async () => {
    if (saving) return;
    if (!validate()) return;
    setSaving(true);
    try {
      await api.put<{ item: MailSettings }>('/api/admin/settings/mail', {
        // API Key 留空且已配置过时传哨兵值，表示保留现有密钥
        apiKey: form.apiKey.trim() ? form.apiKey.trim() : hasApiKey ? MAIL_SECRET_KEEP : '',
        from: form.from.trim(),
        fromName: form.fromName.trim(),
        replyTo: form.replyTo.trim() || null,
      });
      toast.success('邮件设置已保存并生效');
      void fetchSettings();
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : '保存失败，请稍后再试');
    } finally {
      setSaving(false);
    }
  }, [saving, validate, form, hasApiKey, toast, fetchSettings]);

  const errorOf = (key: string) => errors[key];

  if (loading) {
    return (
      <Card className="flex items-center justify-center px-4 py-10 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 邮件设置加载中…
      </Card>
    );
  }
  if (failed) {
    return (
      <Card className="flex items-center justify-center gap-3 px-4 py-10 text-sm text-muted">
        邮件设置加载失败
        <Button variant="ghost" size="sm" onClick={() => void fetchSettings()}>
          重试
        </Button>
      </Card>
    );
  }
  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm font-extrabold text-ink">
        <Mail className="h-4 w-4 text-amber" />
        邮件发送设置
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Resend API Key"
          required
          error={errorOf('apiKey')}
          hint={hasApiKey ? undefined : '在 resend.com 的 API Keys 页面创建'}
        >
          <Input
            type="password"
            value={form.apiKey}
            onChange={(event) => setForm({ ...form, apiKey: event.target.value })}
            placeholder={hasApiKey ? SECRET_PLACEHOLDER : 're_xxxxxxxx'}
          />
        </Field>
        <Field
          label="发件地址"
          required
          error={errorOf('from')}
          hint="必须是 Resend 已验证域名下的纯邮箱地址，不含显示名"
        >
          <Input
            value={form.from}
            onChange={(event) => setForm({ ...form, from: event.target.value })}
            placeholder="noreply@example.com"
          />
        </Field>
        <Field label="发件人名称" required error={errorOf('fromName')}>
          <Input
            value={form.fromName}
            maxLength={60}
            onChange={(event) => setForm({ ...form, fromName: event.target.value })}
            placeholder="例如 空间站小助手"
          />
        </Field>
        <Field label="回复地址" error={errorOf('replyTo')} hint="可选，用户直接回复邮件时接收地址">
          <Input
            value={form.replyTo}
            onChange={(event) => setForm({ ...form, replyTo: event.target.value })}
            placeholder="support@example.com"
          />
        </Field>
      </div>
      <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
        邮件设置保存后立即生效，优先于 .env 中的 RESEND_* 环境变量；后台未配置时仍会回退到环境变量。用于注册验证码、密码重置等系统邮件发送。
      </div>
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
