import type { NotificationSettings } from '@spaceport/shared';
import { prisma } from '../prisma';

export const NOTIFICATION_SETTING_KEY = 'notification';

// 无数据库配置时的默认值：审核结果邮件关闭（零发送，站长显式开启才追发）
const DEFAULT_SETTINGS: NotificationSettings = { reviewResultMailEnabled: false };

function parseStoredSettings(value: string | null): NotificationSettings {
  if (!value) {
    return DEFAULT_SETTINGS;
  }
  try {
    const parsed = JSON.parse(value) as Partial<NotificationSettings>;
    return typeof parsed.reviewResultMailEnabled === 'boolean'
      ? { reviewResultMailEnabled: parsed.reviewResultMailEnabled }
      : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

// 内存缓存：保存设置后立即更新，保证后台改动即时生效
let cachedSettings: NotificationSettings | null = null;

export function invalidateNotificationSettingsCache(): void {
  cachedSettings = null;
}

export async function getStoredNotificationSettings(): Promise<NotificationSettings> {
  if (cachedSettings) {
    return cachedSettings;
  }
  const setting = await prisma.systemSetting.findUnique({
    where: { key: NOTIFICATION_SETTING_KEY },
    select: { value: true },
  });
  cachedSettings = parseStoredSettings(setting?.value ?? null);
  return cachedSettings;
}

export async function saveStoredNotificationSettings(
  settings: NotificationSettings,
): Promise<NotificationSettings> {
  const value = JSON.stringify(settings);
  await prisma.systemSetting.upsert({
    where: { key: NOTIFICATION_SETTING_KEY },
    update: { value },
    create: { key: NOTIFICATION_SETTING_KEY, value },
  });
  cachedSettings = settings;
  return settings;
}
