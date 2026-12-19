import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InflightPrItem } from '../../shared/types';
import { analyticsEnabled, trackEvent } from './analytics';
import { getLibrary, mergeCatalogVersion, recordVisit, saveLibrary } from './packageLibrary';
import {
  changeKey, countWatchAction, countWatchReturn, fetchBatches, markPrRead, mergeLivePrIntoWatched, readWatchedPrs,
  rememberFirstWatch, startPrWatch, WATCH_STORAGE_KEY
} from './tracking';

vi.mock('./analytics', () => ({ trackEvent: vi.fn(), analyticsEnabled: vi.fn(() => true) }));

const pr: InflightPrItem = {
  prNumber: 505199, packageId: 'TylerHats.SyncCrest', title: 'New version', packageName: 'SyncCrest',
  checkedAt: '2026-12-13T10:27:00Z', mergedAt: null, lane: 'update', stage: 'moderator', queueRank: 20,
  targetVersion: '1.4.0', publishedVersion: '1.3.1', laneTotal: 500, estimatedWaitMinutes: null, labels: [],
  author: 'tester', blockingReason: null, createdAt: '', updatedAt: '', htmlUrl: ''
};

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value)
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PR and target tracking', () => {
  it('keeps legacy choices and unread status through reload without a twelve-entry cap', () => {
    const entries = Array.from({ length: 13 }, (_, i) => ({
      prNumber: i + 1, packageId: pr.packageId, lastStage: pr.stage, targetVersion: pr.targetVersion
    }));
    localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify([null, ...entries, entries[0]]));
    const watches = readWatchedPrs();
    expect(watches).toHaveLength(13);
    expect(watches[12]).toMatchObject({ prNumber: 13, requestedVersion: '1.4.0', readKey: 'review' });
    const blocked = mergeLivePrIntoWatched(watches[0], { ...pr, prNumber: 1, stage: 'blocked' });
    localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify([blocked]));
    const [saved] = readWatchedPrs();
    expect(saved.readKey).not.toBe(changeKey(saved));
  });

  it('only retargets after explicit action, even if the edited PR has already been published', () => {
    const watch = startPrWatch(pr);
    const changed = mergeLivePrIntoWatched(watch, {
      ...pr, targetVersion: '1.5', publishedVersion: '1.5', mergedAt: pr.checkedAt!
    });
    expect(changed.requestedVersion).toBe('1.4.0');
    expect(changeKey(changed)).toBe('retarget:1.5');
    expect(markPrRead(changed)).toMatchObject({ requestedVersion: '1.4.0', readKey: 'retarget:1.5' });
    expect(markPrRead(changed, true)).toMatchObject({ requestedVersion: '1.5', readKey: 'published' });
  });

  it('does not announce rank changes and distinguishes merging from catalog confirmation', () => {
    const watched = startPrWatch(pr);
    const moved = mergeLivePrIntoWatched(watched, { ...pr, queueRank: 3 });
    expect(changeKey(moved)).toBe(moved.readKey);
    const merged = { ...pr, mergedAt: pr.checkedAt!, stage: 'publishing' as const };
    const pending = mergeLivePrIntoWatched(moved, merged);
    expect(changeKey(pending)).toBe('merged');
    const live = mergeLivePrIntoWatched(markPrRead(pending), { ...merged, publishedVersion: pr.targetVersion });
    expect(changeKey(live)).toBe('published');
    expect(live.readKey).toBe('merged');
    const newer = mergeLivePrIntoWatched(live, { ...merged, publishedVersion: '1.4.1' });
    expect(changeKey(newer)).toBe('superseded');
    expect(mergeLivePrIntoWatched(newer, pr)).toBe(newer);
  });

  it('keeps the last observation on stale, out-of-order or mismatched responses', () => {
    const entry = startPrWatch(pr);
    for (const patch of [{ stale: true }, { packageId: 'Other.Application' }, { prNumber: 123 },
      { checkedAt: '2026-12-13T10:00:00Z' }]) {
      expect(mergeLivePrIntoWatched(entry, { ...pr, stage: 'blocked', ...patch })).toBe(entry);
    }
  });

  it('continues beyond a failed batch, keeps every key and aborts subsequent work on unmount', async () => {
    const ids = Array.from({ length: 25 }, (_, index) => index + 1);
    const pages: number[][] = [];
    const ctrl = new AbortController();
    const failed = await fetchBatches(ids, 12, ctrl.signal, async batch => {
      pages.push(batch);
      if (batch[0] === 13) throw new Error('unavailable');
    });
    expect(pages.map(page => page.length)).toEqual([12, 12, 1]);
    expect(pages.flat()).toEqual(ids);
    expect([...failed]).toEqual(ids.slice(12, 24));
    const run = vi.fn(async () => ctrl.abort());
    await fetchBatches(ids, 12, ctrl.signal, run);
    expect(run).toHaveBeenCalledOnce();
  });
});

describe('package tracking', () => {
  it('does not prime or consume attribution counters during an internal visit', () => {
    const now = Date.now();
    vi.mocked(analyticsEnabled).mockReturnValueOnce(false);
    rememberFirstWatch();
    expect(localStorage.getItem('wp-first-watch:v1')).toBeNull();
    rememberFirstWatch();
    vi.mocked(analyticsEnabled).mockReturnValueOnce(false);
    countWatchReturn(now + 2 * 86_400_000);
    expect(localStorage.getItem('wp-first-watch:v1:return')).toBeNull();
    countWatchReturn(now + 2 * 86_400_000);
    expect(vi.mocked(trackEvent).mock.calls).toEqual([['watch_first'], ['watch_return_7d']]);
  });

  it('keeps the acknowledged and latest versions unchanged on detail visits and stale refreshes', () => {
    const saved = { id: 'Git.Git', name: 'Git', version: '1.0', favorite: true };
    const changed = mergeCatalogVersion(saved, '2.0', pr.checkedAt);
    saveLibrary([changed]);
    expect(recordVisit(saved.id, saved.name, '2.0')).toBe(true);
    for (let i = 1; i <= 7; i++) recordVisit('App.Id' + i, 'App ' + i, '2');
    const rows = getLibrary();
    expect(rows).toHaveLength(6);
    expect(rows.at(-1)).toEqual(changed);
    expect(mergeCatalogVersion(changed, '0.1', '2025-01-01')).toBe(changed);
    expect(mergeCatalogVersion(changed, '0.1')).toBe(changed);
  });

  it('counts a qualifying follow-up action once across several return visits', () => {
    rememberFirstWatch();
    const now = Date.now();
    countWatchAction(now);
    countWatchAction(now + 8 * 86_400_000);
    expect(vi.mocked(trackEvent).mock.calls.flat()).not.toContain('watch_action_7d');
    countWatchAction(now + 86_400_000);
    countWatchAction(now + 2 * 86_400_000);
    expect(vi.mocked(trackEvent).mock.calls.flat().filter(e => e === 'watch_action_7d')).toHaveLength(1);
  });

  it('counts only a first watch and a single later-day return within seven days', () => {
    const now = Date.now();
    rememberFirstWatch();
    rememberFirstWatch();
    countWatchReturn(now + 8 * 86_400_000);
    countWatchReturn(now + 2 * 86_400_000);
    countWatchReturn(now + 3 * 86_400_000);
    expect(vi.mocked(trackEvent).mock.calls).toEqual([['watch_first'], ['watch_return_7d']]);
  });
});
