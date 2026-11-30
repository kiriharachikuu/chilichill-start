import { HOME_HERO_EMPTY, HOME_HERO_LAYOUTS, type HomeHeroSettings } from '@spaceport/shared';
import { prisma } from '../prisma';

export const HOME_HERO_SETTING_KEY = 'homeHero';

function parseStoredHero(value: string | null): HomeHeroSettings {
  if (!value) {
    return HOME_HERO_EMPTY;
  }
  try {
    const parsed = JSON.parse(value) as Partial<HomeHeroSettings>;
    const textOf = (input: unknown): string | null =>
      typeof input === 'string' && input ? input : null;
    const opacity =
      typeof parsed.overlayOpacity === 'number' && parsed.overlayOpacity >= 0 && parsed.overlayOpacity <= 1
        ? parsed.overlayOpacity
        : HOME_HERO_EMPTY.overlayOpacity;
    return {
      badge: textOf(parsed.badge),
      title: textOf(parsed.title),
      subtitle: textOf(parsed.subtitle),
      ctaText: textOf(parsed.ctaText),
      secondaryText: textOf(parsed.secondaryText),
      secondaryLink: textOf(parsed.secondaryLink),
      backgroundUrl: textOf(parsed.backgroundUrl),
      overlayOpacity: opacity,
      // 旧数据没有 layout 字段，回落居中布局
      layout: HOME_HERO_LAYOUTS.find((value) => value === parsed.layout) ?? HOME_HERO_EMPTY.layout,
      htmlCode: textOf(parsed.htmlCode),
    };
  } catch {
    return HOME_HERO_EMPTY;
  }
}

// 内存缓存：保存设置后立即更新，保证后台改动即时生效
let cachedHero: HomeHeroSettings | null = null;

export async function getStoredHomeHero(): Promise<HomeHeroSettings> {
  if (cachedHero) {
    return cachedHero;
  }
  const setting = await prisma.systemSetting.findUnique({
    where: { key: HOME_HERO_SETTING_KEY },
    select: { value: true },
  });
  cachedHero = parseStoredHero(setting?.value ?? null);
  return cachedHero;
}

export async function saveStoredHomeHero(settings: HomeHeroSettings): Promise<HomeHeroSettings> {
  const value = JSON.stringify(settings);
  await prisma.systemSetting.upsert({
    where: { key: HOME_HERO_SETTING_KEY },
    update: { value },
    create: { key: HOME_HERO_SETTING_KEY, value },
  });
  cachedHero = settings;
  return settings;
}
