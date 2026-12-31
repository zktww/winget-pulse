import { newerVersion, publicationLabel, publicationOf, type Publication } from './publication.js';
import type { InflightPrItem, PackageDetailResponse, RecentMergedPrItem } from './types';

export interface ReleaseFocus {
  target?: string;
  pr?: number;
}

// URL hints are display-only. Never turn a shared target into a command.
export function releaseFocus(params: URLSearchParams): ReleaseFocus {
  const target = params.get('target')?.trim();
  const pr = params.get('pr');
  return {
    ...(target && /^[\p{L}\p{N}][\p{L}\p{N} ._+,()#@-]{0,79}$/u.test(target) ? { target } : {}),
    ...(pr && /^[1-9]\d{0,8}$/.test(pr) ? { pr: Number(pr) } : {})
  };
}

export type ReleaseSource = InflightPrItem | RecentMergedPrItem;

export function releaseState(source: ReleaseSource, current: string | null): Publication | undefined {
  if ('publication' in source && source.publication === 'closed') return 'closed';
  return publicationOf({ ...source, publishedVersion: current });
}

type Evidence = Pick<PackageDetailResponse, 'package' | 'inflightPrs' | 'recentMergedPrs' | 'linkedPr'>;

export function selectRelease(detail: Evidence, focus: ReleaseFocus) {
  const { package: pkg, inflightPrs, recentMergedPrs, linkedPr } = detail;
  const current = pkg.latestVersion;
  const sources: ReleaseSource[] = [
    ...(linkedPr ? [linkedPr] : []),
    ...inflightPrs,
    ...(pkg.inflight &&
    !inflightPrs.some(item => item.prNumber === pkg.inflight!.prNumber) &&
    !recentMergedPrs.some(item => item.prNumber === pkg.inflight!.prNumber)
      ? [pkg.inflight]
      : []),
    ...recentMergedPrs
  ].filter(item => item.packageId.toLowerCase() === pkg.id.toLowerCase());
  // Never substitute the first open PR for an explicit link to another one.
  // For unlisted first submissions (!current), keep showing the merged PR even if Microsoft's CDN build takes >50m.
  const source = focus.pr ? sources.find(item => item.prNumber === focus.pr)
    : focus.target ? sources.find(item => item.targetVersion === focus.target && item.lane !== 'removal')
    : sources.find(item => item.targetVersion && item.lane !== 'removal'
      && !(current && newerVersion(current, item.targetVersion))
      && (!item.mergedAt || !current || releaseState(item, current) === 'pending'));
  const target = focus.target ?? source?.targetVersion ?? null;
  const changed = Boolean(source?.targetVersion && source.targetVersion !== target);
  const stale = Boolean(source && 'stale' in source && source.stale);
  const publication = source ? releaseState(source, current) : undefined;
  const state = source?.lane === 'removal' ? (publication ?? 'removal')
    : publication === 'closed' && !changed ? 'closed'
    : target && current === target ? 'published'
    : target && current && newerVersion(current, target) ? 'superseded'
    : changed ? 'changed'
    : stale ? 'unconfirmed'
    : publication ?? (source && 'stage' in source ? source.stage : 'unconfirmed');
  return { source, target, state, changed, stale } as const;
}

export function releaseLabel(state: ReturnType<typeof selectRelease>['state'], locale: 'zh' | 'en'): string {
  const labels = {
    changed: ['PR 目标已变更', 'PR target changed'],
    removal: ['移除审核中', 'Removal in review'],
    validating: ['自动验证中', 'Validating'],
    moderator: ['人工审核中', 'In review'],
    publishing: ['等待合并', 'Awaiting merge'],
    blocked: ['需要作者处理', 'Action required'],
    unconfirmed: ['目录待确认', 'Not confirmed']
  };
  if (state in labels) return labels[state as keyof typeof labels][locale === 'zh' ? 0 : 1];
  return publicationLabel(state as Publication, locale);
}
