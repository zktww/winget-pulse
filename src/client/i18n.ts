import type { InflightPrItem, PackageCategory } from '../shared/types';

export type Locale = 'zh' | 'en';

export interface PresetPack {
  key: string;
  emoji: string;
  titleZh: string;
  titleEn: string;
  usesLabelZh: string;
  usesLabelEn: string;
  summary: string;
  ids: string[];
}

export const PRESET_PACKS: PresetPack[] = [
  {
    key: 'dev',
    emoji: '🧑‍💻',
    titleZh: '开发者必备',
    titleEn: 'Developer Essentials',
    usesLabelZh: '5 款核心工具',
    usesLabelEn: '5 core apps',
    summary: 'VS Code · Git · Node.js LTS · Windows Terminal · PowerToys',
    ids: [
      'Microsoft.VisualStudioCode',
      'Git.Git',
      'OpenJS.NodeJS.LTS',
      'Microsoft.WindowsTerminal',
      'Microsoft.PowerToys'
    ]
  },
  {
    key: 'design',
    emoji: '🎨',
    titleZh: '设计与创作套装',
    titleEn: 'Creator & Design Suite',
    usesLabelZh: '5 款创作利器',
    usesLabelEn: '5 creative apps',
    summary: 'Figma · Blender · Inkscape · OBS Studio · ShareX',
    ids: [
      'Figma.Figma',
      'BlenderFoundation.Blender',
      'Inkscape.Inkscape',
      'OBSProject.OBSStudio',
      'ShareX.ShareX'
    ]
  },
  {
    key: 'fresh-pc',
    emoji: '🚀',
    titleZh: '新电脑一键装',
    titleEn: 'Fresh PC Starter',
    usesLabelZh: '5 款装机常备',
    usesLabelEn: '5 daily essentials',
    summary: 'Chrome · 7-Zip · VLC · Everything · Obsidian',
    ids: [
      'Google.Chrome',
      '7zip.7zip',
      'VideoLAN.VLC',
      'voidtools.Everything',
      'Obsidian.Obsidian'
    ]
  }
];

export function detectInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'zh';
  try {
    const params = new URLSearchParams(window.location.search);
    const qLang = params.get('lang')?.toLowerCase();
    if (qLang === 'en') return 'en';
    if (qLang === 'zh' || qLang === 'zh-cn') return 'zh';
    const saved = localStorage.getItem('wp-lang');
    if (saved === 'en' || saved === 'zh') return saved;
    const nav = (navigator.language || '').toLowerCase();
    return nav.startsWith('zh') ? 'zh' : 'zh';
  } catch {
    return 'zh';
  }
}

export function detectBrowserDefaultLocale(): Locale {
  if (typeof window === 'undefined') return 'zh';
  try {
    const params = new URLSearchParams(window.location.search);
    const qLang = params.get('lang')?.toLowerCase();
    if (qLang === 'en') return 'en';
    if (qLang === 'zh' || qLang === 'zh-cn') return 'zh';
    const saved = localStorage.getItem('wp-lang');
    if (saved === 'en' || saved === 'zh') return saved;
    // Keep clean canonical URLs in Chinese by default so en-US search crawlers (Googlebot WRS)
    // do not overwrite Chinese canonical pages during client hydration.
    return 'zh';
  } catch {
    return 'zh';
  }
}

export function categoryLabel(cat: PackageCategory, locale: Locale): string {
  const map: Record<PackageCategory, { zh: string; en: string }> = {
    dev: { zh: '开发与终端', en: 'Dev & Terminal' },
    productivity: { zh: '效率与笔记', en: 'Productivity' },
    utility: { zh: '系统与网络', en: 'System & Utilities' },
    media: { zh: '设计影音', en: 'Design & Media' },
    other: { zh: '精选软件', en: 'Software' }
  };
  return map[cat]?.[locale] ?? map.other[locale];
}

export function formatDuration(minutes: number | null | undefined, locale: Locale): string {
  if (minutes === null || minutes === undefined) {
    return locale === 'zh' ? '等待修复' : 'Needs fix';
  }
  if (minutes <= 0) {
    return locale === 'zh' ? '已上线' : 'Live';
  }
  if (minutes < 60) {
    return locale === 'zh' ? `${minutes} 分钟` : `${minutes}m`;
  }
  const hours = minutes / 60;
  if (hours < 36) {
    const rounded = hours < 10 ? hours.toFixed(1).replace(/\.0$/, '') : Math.round(hours).toString();
    return locale === 'zh' ? `${rounded} 小时` : `${rounded}h`;
  }
  const days = (hours / 24).toFixed(1).replace(/\.0$/, '');
  return locale === 'zh' ? `${days} 天` : `${days}d`;
}

export function formatEtaRange(
  pr: Pick<
    InflightPrItem,
    'stage' | 'mergedAt' | 'labels' | 'estimatedWaitMinutes' | 'etaMinMinutes' | 'etaMaxMinutes'
  > | null,
  locale: Locale
): { value: string; unit: string; full: string } {
  if (!pr) {
    const s = locale === 'zh' ? '评估中' : 'Pending';
    return { value: s, unit: '', full: s };
  }
  if (pr.mergedAt && pr.labels.includes('CDN-Synced')) {
    const s = locale === 'zh' ? '已上线' : 'Published';
    return { value: s, unit: '', full: s };
  }
  if (pr.stage === 'blocked') {
    const s = locale === 'zh' ? '等待作者' : 'Needs fix';
    return { value: s, unit: '', full: s };
  }

  const minM = pr.etaMinMinutes ?? pr.estimatedWaitMinutes;
  const maxM = pr.etaMaxMinutes ?? pr.estimatedWaitMinutes;
  if (minM === null || maxM === null || minM === undefined || maxM === undefined) {
    const s = locale === 'zh' ? '评估中' : 'Pending';
    return { value: s, unit: '', full: s };
  }

  if (maxM <= 0) {
    const s = locale === 'zh' ? '已就绪' : 'Ready';
    return { value: s, unit: '', full: s };
  }

  if (maxM < 90) {
    const val = minM === maxM ? `≈${minM}` : `${minM}–${maxM}`;
    const unit = locale === 'zh' ? '分钟' : 'min';
    return { value: val, unit, full: `${val} ${unit}` };
  }

  if (maxM < 48 * 60) {
    const a = (minM / 60).toFixed(1).replace(/\.0$/, '');
    const b = (maxM / 60).toFixed(1).replace(/\.0$/, '');
    const val = a === b ? `≈${a}` : `${a}–${b}`;
    const unit = locale === 'zh' ? '小时' : 'hrs';
    return { value: val, unit, full: `${val} ${unit}` };
  }

  const dMin = Math.max(1, Math.round(minM / 1440));
  const dMax = Math.max(dMin + 1, Math.round(maxM / 1440));
  const val = `${dMin}–${dMax}`;
  const unit = locale === 'zh' ? '天' : 'days';
  return { value: val, unit, full: `${val} ${unit}` };
}

export function formatRelativeAgo(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return '—';
  const diffMs = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return locale === 'zh' ? '刚刚' : 'just now';
  if (mins < 60) return locale === 'zh' ? `${mins} 分钟前` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return locale === 'zh' ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return locale === 'zh' ? `${days} 天前` : `${days}d ago`;
}
