import type { MaintenanceSettings } from '@spaceport/shared';
import { prisma } from '../prisma';

export const MAINTENANCE_SETTING_KEY = 'maintenance';

// 无数据库配置时的默认值：正常运行（与历史行为一致）
const DEFAULT_SETTINGS: MaintenanceSettings = { enabled: false };

function parseStoredSettings(value: string | null): MaintenanceSettings {
  if (!value) {
    return DEFAULT_SETTINGS;
  }
  try {
    const parsed = JSON.parse(value) as Partial<MaintenanceSettings>;
    return typeof parsed.enabled === 'boolean' ? { enabled: parsed.enabled } : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

// 内存缓存：保存设置后立即更新，保证后台开关即时生效
let cachedSettings: MaintenanceSettings | null = null;

export function invalidateMaintenanceSettingsCache(): void {
  cachedSettings = null;
}

export async function getStoredMaintenanceSettings(): Promise<MaintenanceSettings> {
  if (cachedSettings) {
    return cachedSettings;
  }
  const setting = await prisma.systemSetting.findUnique({
    where: { key: MAINTENANCE_SETTING_KEY },
    select: { value: true },
  });
  cachedSettings = parseStoredSettings(setting?.value ?? null);
  return cachedSettings;
}

export async function saveStoredMaintenanceSettings(
  settings: MaintenanceSettings,
): Promise<MaintenanceSettings> {
  const value = JSON.stringify(settings);
  await prisma.systemSetting.upsert({
    where: { key: MAINTENANCE_SETTING_KEY },
    update: { value },
    create: { key: MAINTENANCE_SETTING_KEY, value },
  });
  cachedSettings = settings;
  return settings;
}
