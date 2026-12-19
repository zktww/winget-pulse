import type { PackageCategory } from './types.js';

type Locale = 'zh' | 'en';
export const CATALOG_PAGE_SIZE = 24;

export const CATALOG_CATEGORIES = [
  { id: 'dev', zh: '开发与终端', en: 'Dev & CLI' },
  { id: 'productivity', zh: '效率与笔记', en: 'Productivity' },
  { id: 'utility', zh: '系统与网络', en: 'Utilities' },
  { id: 'media', zh: '设计影音', en: 'Media & Design' },
  { id: 'other', zh: '其他软件', en: 'Other apps' }
] as const satisfies ReadonlyArray<{ id: PackageCategory; zh: string; en: string }>;

export function catalogCategory(id?: string | null) {
  return CATALOG_CATEGORIES.find(category => category.id === id);
}

export function isCatalogMode(mode: string): boolean {
  return mode === 'all' || mode === 'inflight' || mode === 'unlisted';
}

export function catalogHeading(category: string | undefined, locale: Locale): string {
  return catalogCategory(category)?.[locale] ?? (locale === 'zh' ? '软件库' : 'Software Catalog');
}

export function catalogTitle(category: string | undefined, page: number | undefined, locale: Locale): string {
  const heading = catalogHeading(category, locale);
  const suffix = page && page > 1 ? (locale === 'zh' ? ` · 第 ${page} 页` : ` · Page ${page}`) : '';
  return `Windows ${heading}${suffix} | WinGet Pulse`;
}

export function catalogPath(category?: string, page = 1, locale: Locale = 'zh'): string {
  const params = new URLSearchParams();
  const selected = catalogCategory(category);
  if (selected) params.set('category', selected.id);
  if (page > 1) params.set('page', String(page));
  if (locale === 'en') params.set('lang', 'en');
  return params.size ? `/packages?${params}` : '/packages';
}

// Keep every page reachable by nearby links and by jumps of 10, 100, … pages.
// Hundreds of sequential Next requests shouldn't be needed to discover the middle of a catalog.
export function catalogPageNumbers(page: number, totalPages: number): number[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const pages = new Set([1, page, totalPages]);
  for (let step = 1; step < totalPages; step *= 10) {
    if (page - step > 1) pages.add(page - step);
    if (page + step < totalPages) pages.add(page + step);
  }
  return Array.from(pages).sort((a, b) => a - b);
}
