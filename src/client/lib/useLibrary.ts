import { useEffect, useEffectEvent, useState } from 'react';
import { PACK_LIMIT, packParams } from '../../shared/packIds';
import type { PackageSummary } from '../../shared/types';
import { getLibrary, LIBRARY_KEY, mergeCatalogVersion, saveLibrary, type LibraryEntry } from './packageLibrary';
import { fetchBatches } from './tracking';
import { trackEvent } from './analytics';

function isCatalogBehind(snapshot?: string, expected?: string) {
  if (!expected) return false;
  return !snapshot || !Number.isFinite(Date.parse(snapshot)) || Date.parse(snapshot) < Date.parse(expected);
}

export function useLibrary(refreshKey: number, catalogUpdatedAt?: string) {
  const [entries, setEntries] = useState(getLibrary);
  const [failedChecks, setFailedChecks] = useState<Set<string> | null>(null);
  const [storageError, setStorageError] = useState(false);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === LIBRARY_KEY) setEntries(getLibrary());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const save = (next: LibraryEntry[]) => {
    const ok = saveLibrary(next);
    if (ok) setEntries(getLibrary());
    setStorageError(!ok);
    return ok;
  };

  const ids = JSON.stringify(entries.filter(entry => entry.favorite).map(entry => entry.id));
  // Overview and batches load in parallel. Check the latest timestamp at
  // response time so an incoming overview does not restart the same batch.
  const currentCatalog = useEffectEvent(() => catalogUpdatedAt);
  useEffect(() => {
    const ctrl = new AbortController();
    const unavailable = new Set<string>();
    const getPage = async (page: string[], signal: AbortSignal) => {
      const res = await fetch('/api/packages/batch?' + packParams(page), { signal });
      if (!res.ok) throw new Error('Catalog check failed');
      const data = await res.json() as { items: PackageSummary[]; catalogUpdatedAt?: string };
      if (ctrl.signal.aborted) return;
      const latest = new Map(data.items.map(item => [item.id.toLowerCase(), item.latestVersion]));
      const snapshot = data.catalogUpdatedAt;
      if (isCatalogBehind(snapshot, currentCatalog())) {
        page.forEach(id => unavailable.add(id));
        return;
      }
      // Re-read so an in-flight request cannot undo a local acknowledgement or re-add a removed app.
      const current = getLibrary();
      const next = current.map(entry => {
        if (!entry.favorite || !page.includes(entry.id)) return entry;
        const version = latest.get(entry.id.toLowerCase());
        const merged = version ? mergeCatalogVersion(entry, version, snapshot) : entry;
        if (merged === entry) unavailable.add(entry.id);
        return merged;
      });
      save(next);
    };
    void fetchBatches<string>(JSON.parse(ids), PACK_LIMIT, ctrl.signal, getPage).then(failed => {
      if (!ctrl.signal.aborted) setFailedChecks(new Set([...failed, ...unavailable]));
    });
    return () => ctrl.abort();
  }, [refreshKey, ids]);

  const update = (entry: LibraryEntry, favorite: boolean) => {
    const next = getLibrary().map(item => item.id === entry.id
      ? { ...item, favorite, version: entry.latestVersion ?? entry.version } : item);
    if (save(next)) trackEvent(favorite ? 'watch_read' : 'unwatch_package');
  };

  // If overview arrives last, stale results still need a warning and retry.
  const favorites = entries.filter(item => item.favorite);
  const outdated = new Set(failedChecks);
  if (failedChecks) {
    for (const entry of favorites) {
      if (isCatalogBehind(entry.catalogUpdatedAt, catalogUpdatedAt)) outdated.add(entry.id);
    }
  }
  return {
    favorites,
    recent: entries.filter(item => !item.favorite),
    outdated, storageError, update,
    clearRecent: () => save(getLibrary().filter(entry => entry.favorite))
  };
}
