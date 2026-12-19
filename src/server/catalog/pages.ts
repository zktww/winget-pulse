import type { DatabaseSync } from 'node:sqlite';
import { CATALOG_PAGE_SIZE, catalogCategory } from '../../shared/catalog.js';
import type { DbPackageRow } from './search.js';

// Each database is an immutable snapshot. A catalog hot swap gets its own cache.
// Keep only canonical, public browse pages shared by SSR and the API. Live PRs
// are attached by the caller on each read, never retained with the SQLite rows.
const MAX_PAGES = 64;
const snapshots = new WeakMap<DatabaseSync, {
  totals: Map<string, number>;
  pages: Map<string, DbPackageRow[]>;
}>();

export function readCatalogRows(
  db: DatabaseSync, category: string | null, publisher: string | null, limit: number, offset: number
) {
  let cache = snapshots.get(db);
  if (!cache) {
    cache = { totals: new Map(), pages: new Map() };
    snapshots.set(db, cache);
  }
  const filters: string[] = [];
  const args: string[] = [];
  if (category) {
    filters.push('category = ?');
    args.push(category);
  }
  if (publisher) {
    filters.push('publisher = ? COLLATE NOCASE');
    args.push(publisher);
  }
  const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
  const publicCategory = !publisher && (!category || !!catalogCategory(category));
  const group = category ?? 'all';
  let total = publicCategory ? cache.totals.get(group) : undefined;
  if (total === undefined) {
    total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM packages ${where}`).get(...args)?.cnt);
    if (publicCategory) cache.totals.set(group, total);
  }
  if (offset >= total) return { rows: [], total };

  const key = publicCategory && limit === CATALOG_PAGE_SIZE && offset % limit === 0
    ? group + ':' + offset : null;
  const hit = key && cache.pages.get(key);
  if (hit && key) {
    cache.pages.delete(key);
    cache.pages.set(key, hit);
    return { rows: hit, total };
  }
  // Preserve deterministic ordering across pages of identically named editions.
  const rows = db.prepare(`SELECT * FROM packages ${where}
    ORDER BY CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END, name COLLATE NOCASE, id
    LIMIT ? OFFSET ?`).all(...args, limit, offset) as unknown as DbPackageRow[];
  if (key) {
    if (cache.pages.size >= MAX_PAGES) cache.pages.delete(cache.pages.keys().next().value!);
    cache.pages.set(key, rows);
  }
  return { rows, total };
}
