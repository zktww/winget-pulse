import type { Publication } from '../../shared/publication';
import { releaseState, type ReleaseSource } from '../../shared/release';
import type { InflightPrItem, PrLane, PrStage } from '../../shared/types';
import { FIRST_WATCH } from '../../shared/analyticsPrivacy';
import { analyticsEnabled, trackEvent } from './analytics';

export const WATCH_STORAGE_KEY = 'wp-watched-prs:v1';
export interface WatchedPrEntry {
  prNumber: number;
  packageId: string;
  requestedVersion: string | null;
  targetVersion: string | null;
  lastStage: PrStage;
  lane: PrLane;
  publication?: Publication;
  mergedAt: string | null;
  lastRank: number | null;
  rankSource?: InflightPrItem['rankSource'];
  initialRank: number | null;
  checkedAt?: string;
  readKey: string;
}

// A position change or the passage of the sync grace period is not a new release.
export function changeKey(entry: WatchedPrEntry): string {
  if (entry.requestedVersion && entry.targetVersion && entry.requestedVersion !== entry.targetVersion) {
    return 'retarget:' + entry.targetVersion;
  }
  if (entry.publication === 'pending' || entry.publication === 'unconfirmed') return 'merged';
  return entry.publication ?? (entry.lastStage === 'blocked' ? 'blocked' : 'review');
}

export function readWatchedPrs(): WatchedPrEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(WATCH_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<number>();
    const entries: WatchedPrEntry[] = [];
    for (const item of parsed) {
      if (!Number.isSafeInteger(item?.prNumber) || item.prNumber <= 0 || seen.has(item.prNumber)
        || typeof item.packageId !== 'string' || (item.targetVersion != null && typeof item.targetVersion !== 'string')
        || (item.requestedVersion != null && typeof item.requestedVersion !== 'string')) continue;
      if (!['moderator', 'validating', 'publishing', 'blocked'].includes(item.lastStage)) item.lastStage = 'moderator';
      if (!['published', 'superseded', 'pending', 'removed', 'unconfirmed', 'closed'].includes(item.publication)) {
        delete item.publication;
      }
      // Older records only stored the PR title's latest target. Keep it as the initial choice.
      const entry: WatchedPrEntry = {
        ...item, requestedVersion: item.requestedVersion ?? item.targetVersion ?? null
      };
      entry.readKey ??= changeKey(entry);
      entries.push(entry);
      seen.add(item.prNumber);
    }
    return entries;
  } catch { return []; }
}

export function startPrWatch(pr: ReleaseSource): WatchedPrEntry {
  const entry: WatchedPrEntry = {
    prNumber: pr.prNumber,
    packageId: pr.packageId,
    requestedVersion: pr.targetVersion,
    targetVersion: pr.targetVersion,
    lastStage: 'stage' in pr ? pr.stage : 'publishing',
    publication: pr.publication ?? releaseState(pr, pr.publishedVersion ?? null),
    lane: pr.lane,
    mergedAt: pr.mergedAt,
    lastRank: 'queueRank' in pr ? pr.queueRank : null,
    rankSource: 'rankSource' in pr ? pr.rankSource : undefined,
    initialRank: 'queueRank' in pr ? pr.queueRank : null,
    checkedAt: 'checkedAt' in pr ? pr.checkedAt : undefined,
    readKey: ''
  };
  entry.readKey = changeKey(entry);
  return entry;
}

export function mergeLivePrIntoWatched(entry: WatchedPrEntry, live: InflightPrItem): WatchedPrEntry {
  if (live.stale || live.prNumber !== entry.prNumber ||
      (entry.checkedAt && live.checkedAt && Date.parse(live.checkedAt) < Date.parse(entry.checkedAt)) ||
      (entry.mergedAt && !live.mergedAt)) return entry;
  if (entry.packageId !== 'Unknown.PRTitle' &&
      live.packageId.toLowerCase() !== entry.packageId.toLowerCase()) return entry;

  const next = startPrWatch(live);
  if (entry.checkedAt && !live.checkedAt) next.checkedAt = entry.checkedAt;
  return {
    ...next,
    requestedVersion: entry.requestedVersion ?? live.targetVersion,
    targetVersion: live.targetVersion ?? entry.targetVersion,
    initialRank: entry.initialRank ?? next.lastRank,
    readKey: entry.readKey
  };
}

export function markPrRead(entry: WatchedPrEntry, retarget = false): WatchedPrEntry {
  const next = retarget ? { ...entry, requestedVersion: entry.targetVersion } : entry;
  return { ...next, readKey: changeKey(next) };
}

// A failed or incomplete page never invalidates other pages or the last good observation.
export async function fetchBatches<T>(
  keys: T[], size: number, signal: AbortSignal,
  request: (page: T[], signal: AbortSignal) => Promise<void>
) {
  const failed = new Set<T>();
  for (let i = 0; i < keys.length && !signal.aborted; i += size) {
    const page = keys.slice(i, i + size);
    try {
      await request(page, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
    } catch {
      page.forEach(key => failed.add(key));
    }
  }
  return failed;
}

export function rememberFirstWatch() {
  if (!analyticsEnabled()) return;
  try {
    if (localStorage.getItem(FIRST_WATCH)) return;
    localStorage.setItem(FIRST_WATCH, String(Date.now()));
    trackEvent('watch_first');
  } catch { /* Optional counters must not prevent following. */ }
}

// Local time comparison only. No app IDs, version strings or timestamps in event payloads.
function countOnReturn(event: 'watch_return_7d' | 'watch_action_7d', key: string, now: number) {
  if (!analyticsEnabled()) return;
  try {
    const first = Number(localStorage.getItem(FIRST_WATCH));
    if (!first || now <= first || now - first > 7 * 86_400_000 ||
        new Date(now).toDateString() === new Date(first).toDateString()) return;
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
    trackEvent(event);
  } catch { /* Storage disabled. */ }
}

export function countWatchReturn(now = Date.now()) {
  countOnReturn('watch_return_7d', FIRST_WATCH + ':return', now);
}

// Only count an explicit check from a changed row or opening a PR needing attention.
export function countWatchAction(now = Date.now()) {
  trackEvent('watch_change_action');
  countOnReturn('watch_action_7d', FIRST_WATCH + ':action', now);
}
