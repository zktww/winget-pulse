import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReleaseSource } from '../../shared/release';
import type { InflightPrItem } from '../../shared/types';
import type { Locale } from '../i18n';
import { trackEvent } from './analytics';
import {
  markPrRead, fetchBatches, mergeLivePrIntoWatched, readWatchedPrs, rememberFirstWatch, startPrWatch,
  WATCH_STORAGE_KEY, type WatchedPrEntry
} from './tracking';

export type PrWatches = ReturnType<typeof useWatchedPrs>;

export function useWatchedPrs(locale: Locale, toast: (msg: string) => void) {
  const [entries, setEntries] = useState(readWatchedPrs);
  const [outdated, setOutdated] = useState(new Set<number>());
  const [storageError, setStorageError] = useState(false);
  const current = useRef(entries);
  const zh = locale === 'zh';

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === WATCH_STORAGE_KEY) {
        current.current = readWatchedPrs();
        setEntries(current.current);
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const save = useCallback((next: WatchedPrEntry[]) => {
    if (next.every((entry, i) => entry === current.current[i]) && next.length === current.current.length) return true;
    try {
      localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(next));
      setStorageError(false);
      current.current = next;
      setEntries(next);
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  }, []);

  const applyObservations = useCallback((numbers: number[], items: InflightPrItem[]) => {
    const byNum = new Map(items.map(pr => [pr.prNumber, pr]));
    const missing = new Set(numbers);
    save(current.current.map(entry => {
      const live = byNum.get(entry.prNumber);
      if (!live || !missing.has(entry.prNumber)) return entry;
      const updated = mergeLivePrIntoWatched(entry, live);
      if (updated !== entry) missing.delete(entry.prNumber);
      return updated;
    }));
    setOutdated(prev => {
      const next = new Set(prev);
      for (const num of numbers) {
        if (missing.has(num)) next.add(num);
        else next.delete(num);
      }
      return next;
    });
  }, [save]);

  const refresh = useCallback(async (signal: AbortSignal) => {
    const numbers = current.current.map(item => item.prNumber);
    const failed = await fetchBatches(numbers, 12, signal, async (batch, timeout) => {
      const res = await fetch('/api/prs/batch?nums=' + batch.join(','), { signal: timeout });
      if (!res.ok) throw new Error('PR refresh failed');
      const { items } = await res.json() as { items: InflightPrItem[] };
      if (!signal.aborted) applyObservations(batch, items);
    });
    if (!signal.aborted && failed.size) applyObservations([...failed], []);
  }, [applyObservations]);

  const sync = useCallback((item: InflightPrItem) => {
    if (current.current.some(entry => entry.prNumber === item.prNumber)) applyObservations([item.prNumber], [item]);
  }, [applyObservations]);

  const storageMessage = zh ? '无法保存跟踪，请检查浏览器存储权限' : 'Could not save. Check your browser storage settings.';
  const toggle = (pr: ReleaseSource | WatchedPrEntry) => {
    const kept = current.current.filter(entry => entry.prNumber !== pr.prNumber);
    const remove = kept.length < current.current.length;
    if (!remove) {
      if ('requestedVersion' in pr) return;
      kept.unshift(startPrWatch(pr));
    }
    if (!save(kept)) return toast(storageMessage);
    if (!remove) rememberFirstWatch();
    trackEvent(remove ? 'unwatch_target' : 'watch_target');
    toast(remove
      ? zh ? '已取消跟踪 #' + pr.prNumber : 'Unfollowed #' + pr.prNumber
      : zh ? '已保存在此浏览器，回访首页查看变化' : 'Saved in this browser. Visit Home to check for changes.');
  };

  const acknowledge = (pr: WatchedPrEntry, retarget = false) => {
    if (!current.current.includes(pr)) return;
    if (retarget && (!pr.targetVersion || pr.targetVersion === pr.requestedVersion)) return;
    const next = current.current.map(entry => entry === pr ? markPrRead(entry, retarget) : entry);
    if (!save(next)) return toast(storageMessage);
    trackEvent(retarget ? 'watch_retarget' : 'watch_read');
  };
  return { entries, outdated, storageError, toggle, refresh, sync, acknowledge };
}
