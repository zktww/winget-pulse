import type { InflightPrItem } from './types';

export type Publication = 'published' | 'superseded' | 'pending' | 'removed' | 'unconfirmed' | 'closed';

export function publicationLabel(state: Publication, locale: 'zh' | 'en') {
  const labels = {
    published: ['目录已收录', 'In catalog'],
    superseded: ['已有后续版本', 'Newer version live'],
    pending: ['等待目录同步', 'Syncing'],
    removed: ['移除已合并', 'Removal merged'],
    unconfirmed: ['已合并，发布待确认', 'Merge confirmed'],
    closed: ['已关闭，未合并', 'Closed without merge']
  };
  return labels[state][locale === 'zh' ? 0 : 1];
}

// Only compare numeric versions. Custom version strings do not necessarily sort lexically.
export function newerVersion(current: string, target: string) {
  if (![current, target].every(v => /^\d+(?:\.\d+)*$/.test(v))) return false;
  const left = current.split('.').map(BigInt);
  const right = target.split('.').map(BigInt);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const delta = (left[i] ?? 0n) - (right[i] ?? 0n);
    if (delta !== 0n) return delta > 0n;
  }
  return false;
}

export function publicationOf(pr: Pick<InflightPrItem, 'lane' | 'targetVersion' | 'publishedVersion' | 'mergedAt'>,
  now = Date.now()): Publication | undefined {
  if (!pr.mergedAt) return;
  if (pr.lane === 'removal') return 'removed';
  if (!pr.targetVersion) return 'unconfirmed';
  if (pr.publishedVersion === pr.targetVersion) return 'published';
  if (pr.publishedVersion && newerVersion(pr.publishedVersion, pr.targetVersion)) return 'superseded';
  const age = now - Date.parse(pr.mergedAt);
  return age >= 0 && age < 50 * 60_000 ? 'pending' : 'unconfirmed';
}
