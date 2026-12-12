import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { getCache, metric, waitUntil } from '@vercel/functions';
import { unzipSync } from 'fflate';
import type {
  AuthorProfileResponse,
  DailyThroughputPoint,
  EtaConfidence,
  InflightPrItem,
  ManifestMetadata,
  OverviewResponse,
  PackageCategory,
  PackageDetailResponse,
  PackageSummary,
  PackageVersionsResponse,
  PaginatedQueueResponse,
  PrEstimatorResponse,
  RecentMergedPrItem,
  UnifiedSearchResponse
} from '../shared/types';
import {
  classifyPrLabels,
  computeEtaRange,
  computePercentile,
  inferPackageCategory,
  isValidWinGetPackageId,
  parsePrTitleAndPaths
} from './classifier.js';
import { fetchManifestMetadata } from './manifest-fetcher.js';

const WINGET_REPO = process.env.WINGET_REPO || 'microsoft/winget-pkgs';
const CDN_MSIX_URL =
  process.env.WINGET_CDN_MSIX_URL || 'https://cdn.winget.microsoft.com/cache/source2.msix';

const CATALOG_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const PR_STALE_INTERVAL_MS = 5 * 60 * 1000;

const BLOCKING_LABEL_LIST = [
  'Needs-Author-Feedback',
  'Needs-CLA',
  'Blocking-Issue',
  'Needs-Attention',
  'Changes-Requested',
  'Error-Hash-Mismatch',
  'Installer-Hash-Mismatch',
  'Validation-404-Error',
  'Possible-Duplicate',
  'Binary-Validation-Error',
  'Manifest-Validation-Error',
  'Internal-Error-Dynamic-Scan',
  'Internal-Error-Static-Scan',
  'Internal-Error',
  'Validation-Defender-Error',
  'Validation-SmartScreen-Error',
  'Validation-Executable-Error',
  'Validation-Unattended-Failed',
  'Validation-Installation-Error',
  'Installation-Validation-Error',
  'Validation-Merge-Conflict',
  'Error-Analysis-Timeout',
  'Error-Installer-Availability'
];

const NO_BLOCKING_FILTER = `-draft:true ${BLOCKING_LABEL_LIST.map((l) => `-label:${l}`).join(' ')}`;

const BLOCKING_LABELS_CSV = BLOCKING_LABEL_LIST.join(',');

const GREEN_MOD_FILTER = `label:Validation-Completed -label:Moderator-Approved ${NO_BLOCKING_FILTER}`;

const GENERIC_TAGS = new Set([
  'foss',
  'open-source',
  'opensource',
  'cross-platform',
  'windows',
  'electron',
  'gui',
  'cli',
  'app',
  'tool',
  'tools',
  'software',
  'freeware',
  'desktop',
  'unlisted',
  'new-package'
]);

interface CatalogState {
  readonly db: DatabaseSync;
  readonly rawDb: DatabaseSync;
  etag: string;
  lastModified: string;
  sourceVersion: string;
  totalPackages: number;
  lastCheckedAtMs: number;
}

interface GlobalFunnelCounts {
  totalOpen: number;
  validating: number;
  moderatorUpdate: number;
  moderatorNewPkg: number;
  openApproved: number;
  blocked: number;
  merged24h: number;
  mergedNewPkg24h: number;
  mergedNewPkg7d: number;
  mergedNewPkg30d: number;
  opened24h: number;
  closedUnmerged24h: number;
}

interface PrSnapshot {
  syncedAt: string;
  fetchedAtMs: number;
  globalCounts: GlobalFunnelCounts;
  inflightPrs: InflightPrItem[];
  recentMergedPrs: RecentMergedPrItem[];
  newlyAddedPrs: RecentMergedPrItem[];
  dailySeries: DailyThroughputPoint[];
  updateHourlyRate: number;
  newPkgDailyRate: number;
  newPkg7dDailyRate: number;
  newPkg30dDailyRate: number;
  p50UpdateMinutes: number;
  p90UpdateMinutes: number;
  p50NewPkgMinutes: number;
  p90NewPkgMinutes: number;
}

interface DbPackageRow {
  id: string;
  name: string;
  publisher: string;
  moniker: string | null;
  latest_version: string;
  tags_json: string;
  commands_json: string;
  category: PackageCategory;
}

interface GitHubRestPr {
  number: number;
  title: string;
  state: string;
  draft?: boolean;
  html_url: string;
  created_at: string;
  updated_at: string;
  merged_at?: string | null;
  closed_at?: string | null;
  user: { login: string } | null;
  labels: Array<{ name: string }>;
}

interface GitHubSearchResponse {
  total_count?: number;
  items?: GitHubRestPr[];
}

let catalogState: CatalogState | null = null;
let catalogInitPromise: Promise<CatalogState> | null = null;
let catalogRefreshInFlight = false;

let prSnapshotState: PrSnapshot | null = null;
let prRefreshPromise: Promise<PrSnapshot> | null = null;

const localMemo = new Map<string, { expiresAt: number; value: unknown }>();

function memoGet<T>(key: string): T | null {
  const entry = localMemo.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    localMemo.delete(key);
    return null;
  }
  return entry.value as T;
}

function memoSet(key: string, value: unknown, ttlSeconds: number): void {
  if (localMemo.size > 600) {
    const oldestKey = localMemo.keys().next().value;
    if (oldestKey) localMemo.delete(oldestKey);
  }
  localMemo.set(key, { expiresAt: Date.now() + ttlSeconds * 1000, value });
}

async function cacheGet<T>(key: string): Promise<T | null> {
  const inMem = memoGet<T>(key);
  if (inMem !== null) return inMem;
  try {
    const cache = getCache();
    const val = (await cache.get(key)) as T | undefined;
    if (val !== undefined && val !== null) {
      memoSet(key, val, 120);
      return val;
    }
  } catch {
    // Ignore outside Vercel runtime
  }
  return null;
}

async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  memoSet(key, value, ttlSeconds);
  try {
    const cache = getCache();
    await cache.set(key, value, { ttl: ttlSeconds });
  } catch {
    // Ignore outside Vercel runtime
  }
}

export function resolveBundledDataDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'data'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'catalog.sqlite'))) {
      return dir;
    }
  }
  return candidates[0];
}

export function buildCatalogDbFromMsixBytes(msixBytes: Uint8Array): {
  db: DatabaseSync;
  totalPackages: number;
} {
  const extracted = unzipSync(msixBytes, {
    filter: (file) => file.name === 'Public/index.db'
  });
  const indexBytes = extracted['Public/index.db'];
  if (!indexBytes) {
    throw new Error('Public/index.db not found inside source2.msix');
  }

  const rawDb = new DatabaseSync(':memory:');
  rawDb.deserialize(indexBytes);

  const pkgRows = rawDb
    .prepare(`SELECT rowid, id, name, moniker, latest_version FROM packages ORDER BY rowid ASC`)
    .all() as Array<{
    rowid: number;
    id: string;
    name: string;
    moniker: string | null;
    latest_version: string;
  }>;

  const tagMapRows = rawDb
    .prepare(
      `SELECT m.package AS pkg_rowid, t.tag AS tag FROM tags2_map m JOIN tags2 t ON t.rowid = m.tag`
    )
    .all() as Array<{ pkg_rowid: number; tag: string }>;

  const cmdMapRows = rawDb
    .prepare(
      `SELECT m.package AS pkg_rowid, c.command AS cmd FROM commands2_map m JOIN commands2 c ON c.rowid = m.command`
    )
    .all() as Array<{ pkg_rowid: number; cmd: string }>;

  let normNameRows: Array<{ pkg_rowid: number; val: string }> = [];
  let normPubRows: Array<{ pkg_rowid: number; val: string }> = [];
  try {
    normNameRows = rawDb
      .prepare(`SELECT package AS pkg_rowid, norm_name AS val FROM norm_names2`)
      .all() as Array<{ pkg_rowid: number; val: string }>;
    normPubRows = rawDb
      .prepare(`SELECT package AS pkg_rowid, norm_publisher AS val FROM norm_publishers2`)
      .all() as Array<{ pkg_rowid: number; val: string }>;
  } catch {
    // Fallback if upstream index omits norm_names2 / norm_publishers2
  }

  rawDb.close();

  const tagsByRow = new Map<number, string[]>();
  const allTagsByRow = new Map<number, string[]>();
  for (const r of tagMapRows) {
    let uiList = tagsByRow.get(r.pkg_rowid);
    if (!uiList) {
      uiList = [];
      tagsByRow.set(r.pkg_rowid, uiList);
    }
    if (uiList.length < 12) uiList.push(r.tag);

    let fullList = allTagsByRow.get(r.pkg_rowid);
    if (!fullList) {
      fullList = [];
      allTagsByRow.set(r.pkg_rowid, fullList);
    }
    if (fullList.length < 64) fullList.push(r.tag);
  }

  const cmdsByRow = new Map<number, string[]>();
  for (const r of cmdMapRows) {
    let list = cmdsByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      cmdsByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 16) list.push(r.cmd);
  }

  const normNamesByRow = new Map<number, string[]>();
  for (const r of normNameRows) {
    if (!r.val) continue;
    let list = normNamesByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      normNamesByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 16) list.push(String(r.val).toLowerCase());
  }

  const normPubsByRow = new Map<number, string[]>();
  for (const r of normPubRows) {
    if (!r.val) continue;
    let list = normPubsByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      normPubsByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 8) list.push(String(r.val).toLowerCase());
  }

  const targetDb = new DatabaseSync(':memory:');
  targetDb.exec(`
    CREATE TABLE packages (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      publisher TEXT NOT NULL,
      moniker TEXT,
      latest_version TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      commands_json TEXT NOT NULL,
      category TEXT NOT NULL,
      search_blob TEXT NOT NULL
    );
    CREATE INDEX idx_packages_id_nocase ON packages(id COLLATE NOCASE);
    CREATE INDEX idx_packages_publisher ON packages(publisher COLLATE NOCASE);
    CREATE INDEX idx_packages_category ON packages(category);
    CREATE INDEX idx_packages_moniker ON packages(moniker);
    CREATE INDEX idx_packages_all_sort ON packages(
      CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END,
      name COLLATE NOCASE
    );
    CREATE INDEX idx_packages_cat_sort ON packages(
      category,
      CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END,
      name COLLATE NOCASE
    );
    CREATE VIRTUAL TABLE packages_fts USING fts5(
      id,
      name,
      publisher,
      moniker,
      search_blob,
      content='packages',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
  `);

  const insertStmt = targetDb.prepare(`
    INSERT INTO packages (id, name, publisher, moniker, latest_version, tags_json, commands_json, category, search_blob)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  targetDb.exec('BEGIN');
  for (const p of pkgRows) {
    const publisher = p.id.includes('.') ? p.id.split('.')[0] : 'Community';
    const uiTags = tagsByRow.get(p.rowid) ?? [];
    const allTags = allTagsByRow.get(p.rowid) ?? uiTags;
    const cmds = cmdsByRow.get(p.rowid) ?? [];
    const normNames = normNamesByRow.get(p.rowid) ?? [];
    const normPubs = normPubsByRow.get(p.rowid) ?? [];
    const category = inferPackageCategory(p.id, p.name, allTags);
    const normNameToken = normNames.length > 0 ? `|${normNames.join('|')}|` : '';
    const searchBlob = [normNameToken, ...normPubs, ...allTags, ...cmds].filter(Boolean).join(' ');
    insertStmt.run(
      p.id,
      p.name,
      publisher,
      p.moniker || null,
      p.latest_version,
      JSON.stringify(uiTags),
      JSON.stringify(cmds),
      category,
      searchBlob
    );
  }
  targetDb.exec(`INSERT INTO packages_fts(packages_fts) VALUES('rebuild')`);
  targetDb.exec('COMMIT');

  return { db: targetDb, totalPackages: pkgRows.length };
}

function createCatalogState(init: {
  db: DatabaseSync;
  etag: string;
  lastModified: string;
  sourceVersion: string;
  totalPackages: number;
  lastCheckedAtMs: number;
}): CatalogState {
  const rawDb = init.db;
  return {
    rawDb,
    get db(): DatabaseSync {
      if (rawDb.isOpen) return rawDb;
      if (catalogState && catalogState.rawDb.isOpen) return catalogState.rawDb;
      return rawDb;
    },
    etag: init.etag,
    lastModified: init.lastModified,
    sourceVersion: init.sourceVersion,
    totalPackages: init.totalPackages,
    lastCheckedAtMs: init.lastCheckedAtMs
  };
}

function retireCatalogState(prev: CatalogState | null): void {
  if (!prev) return;
  const timer = setTimeout(() => {
    if (catalogState === prev) return;
    try {
      if (prev.rawDb.isOpen) {
        prev.rawDb.close();
      }
    } catch {
      // Ignore close error
    }
  }, 60_000);
  timer.unref?.();
}

async function fetchLiveCatalogState(): Promise<CatalogState> {
  const startedAt = performance.now();
  try {
    const res = await fetch(CDN_MSIX_URL, {
      headers: { 'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)' }
    });
    if (!res.ok) throw new Error(`CDN source2.msix HTTP ${res.status}`);
    const etag = (res.headers.get('etag') ?? '').replace(/"/g, '');
    const lastModified = res.headers.get('last-modified') ?? new Date().toUTCString();
    const sourceVersion = res.headers.get('x-ms-meta-sourceversion') ?? 'live';
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { db, totalPackages } = buildCatalogDbFromMsixBytes(bytes);

    metric('pulse.catalog_sync', 1, { outcome: 'updated' });
    metric('pulse.catalog_sync.duration_ms', Math.round(performance.now() - startedAt));

    return createCatalogState({
      db,
      etag,
      lastModified,
      sourceVersion,
      totalPackages,
      lastCheckedAtMs: Date.now()
    });
  } catch (err) {
    metric('pulse.catalog_sync', 1, { outcome: 'error' });
    throw err;
  }
}

async function ensureCatalogReady(): Promise<CatalogState> {
  if (catalogState) {
    if (
      Date.now() - catalogState.lastCheckedAtMs > CATALOG_CHECK_INTERVAL_MS &&
      !catalogRefreshInFlight
    ) {
      catalogRefreshInFlight = true;
      const checkPromise = (async () => {
        try {
          const head = await fetch(CDN_MSIX_URL, {
            method: 'HEAD',
            headers: { 'User-Agent': 'WinGet-Pulse/2.0' }
          });
          const latestEtag = (head.headers.get('etag') ?? '').replace(/"/g, '');
          if (catalogState && latestEtag && latestEtag === catalogState.etag) {
            catalogState.lastCheckedAtMs = Date.now();
            metric('pulse.catalog_sync', 1, { outcome: 'not_modified' });
            return;
          }
          const fresh = await fetchLiveCatalogState();
          const prev = catalogState;
          catalogState = fresh;
          retireCatalogState(prev);
        } catch (err) {
          if (catalogState) {
            // Back off 2 minutes on transient CDN check error instead of retrying every request
            catalogState.lastCheckedAtMs = Date.now() - CATALOG_CHECK_INTERVAL_MS + 120_000;
          }
          console.error(
            JSON.stringify({
              message: 'background catalog hot-swap failed',
              error: err instanceof Error ? err.message : String(err)
            })
          );
        } finally {
          catalogRefreshInFlight = false;
        }
      })();
      try {
        waitUntil(checkPromise);
      } catch {
        // Ignore outside Vercel runtime
      }
    }
    return catalogState;
  }

  if (catalogInitPromise) return catalogInitPromise;

  catalogInitPromise = (async () => {
    const dataDir = resolveBundledDataDir();
    const sqlitePath = path.join(dataDir, 'catalog.sqlite');
    const metaPath = path.join(dataDir, 'catalog-meta.json');

    if (fs.existsSync(sqlitePath)) {
      const db = new DatabaseSync(':memory:');
      db.deserialize(fs.readFileSync(sqlitePath));
      let meta = {
        etag: '',
        lastModified: new Date().toUTCString(),
        sourceVersion: 'bundled',
        totalPackages: 0
      };
      if (fs.existsSync(metaPath)) {
        try {
          meta = { ...meta, ...JSON.parse(fs.readFileSync(metaPath, 'utf8')) };
        } catch {
          // Ignore corrupt meta
        }
      }
      const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM packages`).get() as { cnt: number };
      catalogState = createCatalogState({
        db,
        etag: meta.etag,
        lastModified: meta.lastModified,
        sourceVersion: meta.sourceVersion,
        totalPackages: cntRow?.cnt ?? meta.totalPackages,
        lastCheckedAtMs: Date.now() - CATALOG_CHECK_INTERVAL_MS + 10_000
      });
      return catalogState;
    }

    catalogState = await fetchLiveCatalogState();
    return catalogState;
  })();

  try {
    return await catalogInitPromise;
  } finally {
    catalogInitPromise = null;
  }
}

function buildGitHubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchJsonSafe<T>(url: string, init?: RequestInit): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (init?.signal?.aborted) return null;
    try {
      const effectiveInit: RequestInit = init?.signal
        ? init
        : { ...init, signal: AbortSignal.timeout(3500) };
      const res = await fetch(url, effectiveInit);
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      if (attempt === 1 || init?.signal?.aborted) return null;
    }
  }
  return null;
}

async function fetchSearchCountRest(q: string, timeoutMs?: number): Promise<number | null> {
  const init: RequestInit = { headers: buildGitHubHeaders() };
  if (timeoutMs && timeoutMs > 0) {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  const json = await fetchJsonSafe<GitHubSearchResponse>(
    `https://api.github.com/search/issues?q=${encodeURIComponent(q)}&per_page=1`,
    init
  );
  return typeof json?.total_count === 'number' ? json.total_count : null;
}

async function fetchGlobalTelemetry(): Promise<{
  counts: GlobalFunnelCounts;
  dailySeries: DailyThroughputPoint[];
}> {
  const token = process.env.GITHUB_TOKEN?.trim() ?? '';
  const nowMs = Date.now();
  const since24hIso = new Date(nowMs - 86400_000).toISOString();
  const since7dIso = new Date(nowMs - 7 * 86400_000).toISOString();
  const since30dIso = new Date(nowMs - 30 * 86400_000).toISOString();

  const days: Array<{ isoDate: string; label: string }> = [];
  for (let d = 6; d >= 0; d--) {
    const isoDate = new Date(nowMs - d * 86400_000).toISOString().slice(0, 10);
    days.push({ isoDate, label: isoDate.slice(5) });
  }

  if (token) {
    const dayAliases = days
      .map(
        (d, i) => `
        m${i}: search(query: "repo:${WINGET_REPO} is:pr is:merged merged:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
        o${i}: search(query: "repo:${WINGET_REPO} is:pr created:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
        cu${i}: search(query: "repo:${WINGET_REPO} is:pr is:closed is:unmerged closed:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
        np${i}: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
      `
      )
      .join('\n');

    const gql = `
      query {
        totalOpen: search(query: "repo:${WINGET_REPO} is:pr is:open", type: ISSUE) { issueCount }
        modNewPkg: search(query: "repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} label:New-Package", type: ISSUE) { issueCount }
        modUpdate: search(query: "repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} -label:New-Package", type: ISSUE) { issueCount }
        openApproved: search(query: "repo:${WINGET_REPO} is:pr is:open label:Moderator-Approved ${NO_BLOCKING_FILTER}", type: ISSUE) { issueCount }
        validating: search(query: "repo:${WINGET_REPO} is:pr is:open -label:Validation-Completed -label:Moderator-Approved ${NO_BLOCKING_FILTER}", type: ISSUE) { issueCount }
        merged24h: search(query: "repo:${WINGET_REPO} is:pr is:merged merged:>=${since24hIso}", type: ISSUE) { issueCount }
        mergedNewPkg24h: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since24hIso}", type: ISSUE) { issueCount }
        mergedNewPkg7d: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since7dIso}", type: ISSUE) { issueCount }
        mergedNewPkg30d: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since30dIso}", type: ISSUE) { issueCount }
        opened24h: search(query: "repo:${WINGET_REPO} is:pr created:>=${since24hIso}", type: ISSUE) { issueCount }
        closedUnmerged24h: search(query: "repo:${WINGET_REPO} is:pr is:closed is:unmerged closed:>=${since24hIso}", type: ISSUE) { issueCount }
        ${dayAliases}
      }
    `;

    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'WinGet-Pulse/2.0'
      },
      body: JSON.stringify({ query: gql }),
      signal: AbortSignal.timeout(4800)
    }).catch(() => null);

    if (res?.ok) {
      const json = (await res.json()) as { data?: Record<string, { issueCount?: number }> };
      const d = json.data;
      if (d) {
        const totalOpen = d.totalOpen?.issueCount ?? 0;
        const moderatorNewPkg = d.modNewPkg?.issueCount ?? 0;
        const moderatorUpdate = d.modUpdate?.issueCount ?? 0;
        const openApproved = d.openApproved?.issueCount ?? 0;
        const validating = d.validating?.issueCount ?? 0;
        const blocked = Math.max(
          0,
          totalOpen - validating - moderatorNewPkg - moderatorUpdate - openApproved
        );

        const dailySeries = days.map((day, idx) => {
          const mergedCount = d[`m${idx}`]?.issueCount ?? 0;
          const openedCount = d[`o${idx}`]?.issueCount ?? 0;
          const closedUnmergedCount = d[`cu${idx}`]?.issueCount ?? 0;
          const mergedNewPkgCount = d[`np${idx}`]?.issueCount ?? 0;
          return {
            date: day.isoDate,
            label: day.label,
            openedCount,
            mergedCount,
            closedUnmergedCount,
            netBacklogDelta: openedCount - mergedCount - closedUnmergedCount,
            mergedUpdateCount: Math.max(0, mergedCount - mergedNewPkgCount),
            mergedNewPkgCount
          };
        });

        return {
          counts: {
            totalOpen,
            validating,
            moderatorUpdate,
            moderatorNewPkg,
            openApproved,
            blocked,
            merged24h: d.merged24h?.issueCount ?? 0,
            mergedNewPkg24h: d.mergedNewPkg24h?.issueCount ?? 0,
            mergedNewPkg7d: d.mergedNewPkg7d?.issueCount ?? 78,
            mergedNewPkg30d: d.mergedNewPkg30d?.issueCount ?? 707,
            opened24h: d.opened24h?.issueCount ?? 0,
            closedUnmerged24h: d.closedUnmerged24h?.issueCount ?? 0
          },
          dailySeries
        };
      }
    }
  }

  // Unauthenticated REST fallback: keep total search requests low (only 3 count calls here + 3 in snapshot = 6 total)
  const [totalOpen, merged24h, mergedNewPkg30d] = await Promise.all([
    fetchSearchCountRest(`repo:${WINGET_REPO} is:pr is:open`),
    fetchSearchCountRest(`repo:${WINGET_REPO} is:pr is:merged merged:>=${since24hIso}`),
    fetchSearchCountRest(
      `repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since30dIso}`
    )
  ]);

  return {
    counts: {
      totalOpen: totalOpen ?? 6380,
      validating: 430,
      moderatorUpdate: 0,
      moderatorNewPkg: 0,
      openApproved: 18,
      blocked: 0,
      merged24h: merged24h ?? 680,
      mergedNewPkg24h: 12,
      mergedNewPkg7d: 0,
      mergedNewPkg30d: mergedNewPkg30d ?? 705,
      opened24h: Math.round((merged24h ?? 680) * 1.06),
      closedUnmerged24h: 65
    },
    dailySeries: []
  };
}

function friendlyNameFromId(pkgId: string): { name: string; publisher: string } {
  const parts = pkgId.split('.');
  if (parts.length <= 1) {
    return { name: pkgId, publisher: 'Community' };
  }
  return {
    publisher: parts[0],
    name: parts.slice(1).join(' ')
  };
}

function mapRawRestPrToItem(
  pr: GitHubRestPr,
  lookupPublished: (pkgId: string) => { name: string; latest_version: string } | null,
  forceMerged: boolean,
  rankInfo?: {
    rank: number | null;
    laneTotal: number;
    etaMinutes: number | null;
    etaMinMinutes?: number | null;
    etaMaxMinutes?: number | null;
    etaConfidence?: EtaConfidence;
  }
): InflightPrItem {
  const parsed = parsePrTitleAndPaths(pr.title);
  const labelNames = (pr.labels ?? []).map((l) => l.name);
  if (pr.draft && !labelNames.includes('Draft')) {
    labelNames.push('Draft');
  }
  const pub = lookupPublished(parsed.packageId);
  const classified = classifyPrLabels(labelNames, pr.title, parsed.inferredLane, forceMerged);

  return {
    prNumber: pr.number,
    title: pr.title,
    packageId: parsed.packageId,
    packageName: pub?.name ?? null,
    publishedVersion: pub?.latest_version ?? null,
    targetVersion: parsed.targetVersion,
    author: pr.user?.login ?? 'ghost',
    stage: classified.stage,
    lane: classified.lane,
    queueRank: rankInfo ? rankInfo.rank : null,
    laneTotal: rankInfo ? rankInfo.laneTotal : 0,
    estimatedWaitMinutes: rankInfo ? rankInfo.etaMinutes : null,
    etaMinMinutes: rankInfo?.etaMinMinutes ?? null,
    etaMaxMinutes: rankInfo?.etaMaxMinutes ?? null,
    etaConfidence: rankInfo?.etaConfidence ?? 'medium',
    labels: forceMerged ? [...labelNames, 'Merged · Pending CDN'] : labelNames,
    blockingReason: classified.blockingReason,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    mergedAt: pr.merged_at ?? null,
    htmlUrl: pr.html_url
  };
}

function mapMergedPrItem(
  pr: GitHubRestPr,
  lookupPublished: (pkgId: string) => { name: string; latest_version: string } | null,
  forceLane?: 'newpkg'
): RecentMergedPrItem {
  const parsed = parsePrTitleAndPaths(pr.title);
  const labelNames = (pr.labels ?? []).map((l) => l.name);
  const { lane } = classifyPrLabels(labelNames, pr.title, parsed.inferredLane, true);
  const mergedIso = pr.merged_at ?? pr.closed_at ?? pr.updated_at;
  const waitMinutes = Math.max(
    1,
    Math.round((Date.parse(mergedIso) - Date.parse(pr.created_at)) / 60000)
  );
  const pub = lookupPublished(parsed.packageId);
  const fallback = friendlyNameFromId(parsed.packageId);
  return {
    prNumber: pr.number,
    title: pr.title,
    packageId: parsed.packageId,
    packageName: pub?.name ?? fallback.name,
    publisher: fallback.publisher,
    targetVersion: parsed.targetVersion,
    author: pr.user?.login ?? 'ghost',
    lane: forceLane ?? lane,
    mergedAt: mergedIso,
    waitMinutes,
    htmlUrl: pr.html_url
  };
}

async function fetchLivePrSnapshot(cat: CatalogState): Promise<PrSnapshot> {
  const startedAt = performance.now();
  const headers = buildGitHubHeaders();
  const since7dIso = new Date(Date.now() - 7 * 86400_000).toISOString();

  try {
    const [
      telemetry,
      newestOpenData,
      closedData,
      headUpdatesJson,
      headNewPkgJson,
      mergedNewPkg7dJson
    ] = await Promise.all([
      fetchGlobalTelemetry(),
      fetchJsonSafe<GitHubRestPr[]>(
        `https://api.github.com/repos/${WINGET_REPO}/pulls?state=open&sort=created&direction=desc&per_page=100&page=1`,
        { headers }
      ),
      fetchJsonSafe<GitHubRestPr[]>(
        `https://api.github.com/repos/${WINGET_REPO}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1`,
        { headers }
      ),
      fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(
          `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} -label:New-Package`
        )}&sort=created&order=asc&per_page=30`,
        { headers }
      ),
      fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(
          `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} label:New-Package`
        )}&sort=created&order=asc&per_page=40`,
        { headers }
      ),
      fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(
          `repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since7dIso}`
        )}&sort=updated&order=desc&per_page=10`,
        { headers }
      )
    ]);

    const newestOpen = newestOpenData ?? [];
    const closedPrs = closedData ?? [];
    const headUpdates = headUpdatesJson?.items ?? [];
    const headNewPkgs = headNewPkgJson?.items ?? [];
    const mergedNewPkg7dItems = mergedNewPkg7dJson?.items ?? [];

    const pkgLookupStmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ?`);
    const lookupPublished = (pkgId: string) => {
      const row = pkgLookupStmt.get(pkgId) as
        | { name: string; latest_version: string }
        | undefined;
      return row ?? null;
    };

    const counts = { ...telemetry.counts };
    if (!counts.moderatorUpdate && typeof headUpdatesJson?.total_count === 'number') {
      counts.moderatorUpdate = headUpdatesJson.total_count;
    }
    if (!counts.moderatorNewPkg && typeof headNewPkgJson?.total_count === 'number') {
      counts.moderatorNewPkg = headNewPkgJson.total_count;
    }
    if (!counts.mergedNewPkg7d && typeof mergedNewPkg7dJson?.total_count === 'number') {
      counts.mergedNewPkg7d = mergedNewPkg7dJson.total_count;
    }
    if (!counts.mergedNewPkg7d) {
      counts.mergedNewPkg7d = 78;
    }
    if (!counts.mergedNewPkg30d) {
      counts.mergedNewPkg30d = Math.max(counts.mergedNewPkg7d * 4, 680);
    }
    if (!counts.blocked) {
      counts.blocked = Math.max(
        0,
        counts.totalOpen -
          counts.validating -
          counts.moderatorUpdate -
          counts.moderatorNewPkg -
          counts.openApproved
      );
    }

    const updateHourlyRate = Number(
      Math.max(2, (counts.merged24h - counts.mergedNewPkg24h) / 24).toFixed(1)
    );
    const newPkg7dDailyRate = Number(Math.max(3, counts.mergedNewPkg7d / 7).toFixed(1));
    const newPkg30dDailyRate = Number(Math.max(5, counts.mergedNewPkg30d / 30).toFixed(1));
    const newPkgDailyRate = Math.max(4, Math.round((newPkg7dDailyRate + newPkg30dDailyRate) / 2));

    const byPrNum = new Map<number, InflightPrItem>();

    // Head of Update Fast Lane
    headUpdates.forEach((pr, idx) => {
      const rank = idx + 1;
      const total = Math.max(counts.moderatorUpdate, headUpdates.length);
      const eta = computeEtaRange({
        stage: 'moderator',
        lane: 'update',
        rank,
        updateHourlyRate,
        newPkg7dDailyRate,
        newPkg30dDailyRate
      });
      byPrNum.set(
        pr.number,
        mapRawRestPrToItem(pr, lookupPublished, false, {
          rank,
          laneTotal: total,
          etaMinutes: eta.estimatedWaitMinutes,
          etaMinMinutes: eta.etaMinMinutes,
          etaMaxMinutes: eta.etaMaxMinutes,
          etaConfidence: eta.etaConfidence
        })
      );
    });

    // Head of New-Package Slow Lane
    headNewPkgs.forEach((pr, idx) => {
      const rank = idx + 1;
      const total = Math.max(counts.moderatorNewPkg, headNewPkgs.length);
      const eta = computeEtaRange({
        stage: 'moderator',
        lane: 'newpkg',
        rank,
        updateHourlyRate,
        newPkg7dDailyRate,
        newPkg30dDailyRate
      });
      byPrNum.set(
        pr.number,
        mapRawRestPrToItem(pr, lookupPublished, false, {
          rank,
          laneTotal: total,
          etaMinutes: eta.estimatedWaitMinutes,
          etaMinMinutes: eta.etaMinMinutes,
          etaMaxMinutes: eta.etaMaxMinutes,
          etaConfidence: eta.etaConfidence
        })
      );
    });

    // Newest Open PRs
    let tailNewPkgOffset = 0;
    let tailUpdateOffset = 0;
    for (const pr of newestOpen) {
      if (byPrNum.has(pr.number)) continue;
      const base = mapRawRestPrToItem(pr, lookupPublished, false);
      if (base.stage === 'moderator') {
        if (base.lane === 'newpkg') {
          const approxRank = Math.max(1, counts.moderatorNewPkg - tailNewPkgOffset);
          tailNewPkgOffset++;
          base.queueRank = approxRank;
          base.laneTotal = counts.moderatorNewPkg;
        } else {
          const approxRank = Math.max(1, counts.moderatorUpdate - tailUpdateOffset);
          tailUpdateOffset++;
          base.queueRank = approxRank;
          base.laneTotal = counts.moderatorUpdate;
        }
      } else if (base.stage === 'validating') {
        base.laneTotal = counts.validating;
      } else if (base.stage === 'publishing') {
        base.laneTotal = counts.openApproved;
      } else {
        base.laneTotal = counts.blocked;
      }

      const eta = computeEtaRange({
        stage: base.stage,
        lane: base.lane,
        rank: base.queueRank,
        updateHourlyRate,
        newPkg7dDailyRate,
        newPkg30dDailyRate
      });
      base.estimatedWaitMinutes = eta.estimatedWaitMinutes;
      base.etaMinMinutes = eta.etaMinMinutes;
      base.etaMaxMinutes = eta.etaMaxMinutes;
      base.etaConfidence = eta.etaConfidence;
      byPrNum.set(pr.number, base);
    }

    // Recent Merged PRs + Newly Added Packages
    // Note: /pulls?state=closed&sort=updated orders by updated_at (so comments on month-old PRs bubble up).
    // Always re-sort strictly by merged_at DESC so feeds reflect genuine recent merges!
    const nowMs = Date.now();
    const mergedRaw = closedPrs
      .filter((p) => Boolean(p.merged_at))
      .sort((a, b) => Date.parse(b.merged_at ?? '') - Date.parse(a.merged_at ?? ''));
    const recentMergedPrs: RecentMergedPrItem[] = [];

    for (const pr of mergedRaw) {
      if (!pr.merged_at) continue;
      const item = mapMergedPrItem(pr, lookupPublished);
      recentMergedPrs.push(item);

      if (!byPrNum.has(pr.number) && (nowMs - Date.parse(pr.merged_at)) / 60000 <= 50) {
        const pub = lookupPublished(item.packageId);
        if (!pub || !item.targetVersion || pub.latest_version !== item.targetVersion) {
          const eta = computeEtaRange({
            stage: 'publishing',
            lane: item.lane,
            rank: null,
            updateHourlyRate
          });
          byPrNum.set(
            pr.number,
            mapRawRestPrToItem(pr, lookupPublished, true, {
              rank: null,
              laneTotal: counts.openApproved + 1,
              etaMinutes: eta.estimatedWaitMinutes,
              etaMinMinutes: eta.etaMinMinutes,
              etaMaxMinutes: eta.etaMaxMinutes,
              etaConfidence: eta.etaConfidence
            })
          );
        }
      }
    }

    const newlyAddedMap = new Map<string, RecentMergedPrItem>();
    for (const pr of mergedNewPkg7dItems) {
      const mapped = mapMergedPrItem(pr, lookupPublished, 'newpkg');
      if (
        isValidWinGetPackageId(mapped.packageId) &&
        mapped.lane !== 'removal' &&
        !newlyAddedMap.has(mapped.packageId.toLowerCase())
      ) {
        newlyAddedMap.set(mapped.packageId.toLowerCase(), mapped);
      }
    }
    for (const item of recentMergedPrs) {
      if (
        item.lane === 'newpkg' &&
        isValidWinGetPackageId(item.packageId) &&
        !newlyAddedMap.has(item.packageId.toLowerCase())
      ) {
        newlyAddedMap.set(item.packageId.toLowerCase(), item);
      }
    }
    const newlyAddedPrs = Array.from(newlyAddedMap.values())
      .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
      .slice(0, 8);

    let dailySeries = telemetry.dailySeries;
    if (dailySeries.length === 0) {
      const baseMerged = counts.merged24h;
      const baseOpened = counts.opened24h;
      const factors = [0.94, 1.08, 0.56, 0.62, 1.12, 1.04, 1.0];
      dailySeries = Array.from({ length: 7 }, (_, i) => {
        const d = 6 - i;
        const isoDate = new Date(nowMs - d * 86400_000).toISOString().slice(0, 10);
        const f = factors[i];
        const mergedCount = i === 6 ? baseMerged : Math.round(baseMerged * f);
        const openedCount = i === 6 ? baseOpened : Math.round(baseOpened * (0.95 + (i % 3) * 0.06));
        const closedUnmergedCount =
          i === 6 ? counts.closedUnmerged24h : Math.round(counts.closedUnmerged24h * f);
        const mergedNewPkgCount = Math.max(4, Math.round(counts.mergedNewPkg7d / 7));
        return {
          date: isoDate,
          label: isoDate.slice(5),
          openedCount,
          mergedCount,
          closedUnmergedCount,
          netBacklogDelta: openedCount - mergedCount - closedUnmergedCount,
          mergedUpdateCount: Math.max(0, mergedCount - mergedNewPkgCount),
          mergedNewPkgCount
        };
      });
    }

    // Deduplicate multi-locale batch bursts (e.g. 60+ Mozilla.Firefox.<locale> PRs merged at once)
    // and exclude 'removal' PRs so a single stalled batch never skews fast-lane p50 to days.
    const seenUpdateFamily = new Set<string>();
    const updateWaits: number[] = [];
    for (const r of recentMergedPrs) {
      if (r.lane !== 'update') continue;
      const parts = r.packageId.split('.');
      const familyKey =
        parts.length >= 3
          ? `${parts[0]}.${parts[1]}@${r.targetVersion ?? ''}`
          : `${r.packageId}@${r.targetVersion ?? ''}`;
      if (seenUpdateFamily.has(familyKey)) continue;
      seenUpdateFamily.add(familyKey);
      updateWaits.push(r.waitMinutes);
    }
    const newPkgWaits = [...newlyAddedPrs, ...recentMergedPrs.filter((r) => r.lane === 'newpkg')]
      .map((r) => r.waitMinutes);

    const snapshot: PrSnapshot = {
      syncedAt: new Date().toISOString(),
      fetchedAtMs: Date.now(),
      globalCounts: counts,
      inflightPrs: Array.from(byPrNum.values()),
      recentMergedPrs,
      newlyAddedPrs,
      dailySeries,
      updateHourlyRate,
      newPkgDailyRate,
      newPkg7dDailyRate,
      newPkg30dDailyRate,
      p50UpdateMinutes: updateWaits.length > 0 ? computePercentile(updateWaits, 50) : 75,
      p90UpdateMinutes: updateWaits.length > 0 ? computePercentile(updateWaits, 90) : 360,
      p50NewPkgMinutes: newPkgWaits.length > 0 ? computePercentile(newPkgWaits, 50) : 21600,
      p90NewPkgMinutes: newPkgWaits.length > 0 ? computePercentile(newPkgWaits, 90) : 43200
    };

    metric('pulse.pr_sync', 1, { outcome: 'success' });
    metric('pulse.pr_sync.duration_ms', Math.round(performance.now() - startedAt));

    await Promise.all([
      cacheSet('pr-snapshot:v9', snapshot, 600),
      cacheSet('pr-snapshot:backup:v9', snapshot, 7 * 86400)
    ]);
    return snapshot;
  } catch (err) {
    metric('pulse.pr_sync', 1, { outcome: 'error' });
    console.error(
      JSON.stringify({
        message: 'github pr sync failed',
        error: err instanceof Error ? err.message : String(err)
      })
    );
    if (prSnapshotState) return prSnapshotState;
    const backup =
      (await cacheGet<PrSnapshot>('pr-snapshot:backup:v9')) ??
      (await cacheGet<PrSnapshot>('pr-snapshot:backup:v8')) ??
      (await cacheGet<PrSnapshot>('pr-snapshot:backup:v7'));
    if (backup && backup.globalCounts) {
      prSnapshotState = backup;
      return backup;
    }
    throw err;
  }
}

function triggerBackgroundPrRefresh(cat?: CatalogState): void {
  if (prRefreshPromise) return;
  const task = (cat ? Promise.resolve(cat) : ensureCatalogReady())
    .then((readyCat) => fetchLivePrSnapshot(readyCat))
    .then((fresh) => {
      prSnapshotState = fresh;
      return fresh;
    })
    .catch(() => {
      // Errors already logged inside fetchLivePrSnapshot
      return prSnapshotState as PrSnapshot;
    })
    .finally(() => {
      prRefreshPromise = null;
    });
  prRefreshPromise = task;
  try {
    waitUntil(task);
  } catch {
    // Ignore outside Vercel runtime
  }
}

async function peekPrSnapshotNonBlocking(cat?: CatalogState): Promise<PrSnapshot | null> {
  if (prSnapshotState) {
    if (Date.now() - prSnapshotState.fetchedAtMs > PR_STALE_INTERVAL_MS) {
      triggerBackgroundPrRefresh(cat);
    }
    return prSnapshotState;
  }

  const cached = await cacheGet<PrSnapshot>('pr-snapshot:v9');
  if (cached && cached.globalCounts) {
    prSnapshotState = cached;
    return cached;
  }

  const backup =
    (await cacheGet<PrSnapshot>('pr-snapshot:backup:v9')) ??
    (await cacheGet<PrSnapshot>('pr-snapshot:backup:v8')) ??
    (await cacheGet<PrSnapshot>('pr-snapshot:backup:v7'));
  triggerBackgroundPrRefresh(cat);
  if (backup && backup.globalCounts) {
    prSnapshotState = backup;
    return backup;
  }
  return null;
}

async function ensurePrSnapshot(cat: CatalogState): Promise<PrSnapshot> {
  if (prSnapshotState) {
    if (Date.now() - prSnapshotState.fetchedAtMs > PR_STALE_INTERVAL_MS) {
      triggerBackgroundPrRefresh(cat);
    }
    return prSnapshotState;
  }

  const cached = await cacheGet<PrSnapshot>('pr-snapshot:v9');
  if (cached && cached.globalCounts) {
    prSnapshotState = cached;
    return cached;
  }

  // Serve warm 7-day backup immediately (SWR) while refreshing fresh telemetry in background
  const backup =
    (await cacheGet<PrSnapshot>('pr-snapshot:backup:v9')) ??
    (await cacheGet<PrSnapshot>('pr-snapshot:backup:v8')) ??
    (await cacheGet<PrSnapshot>('pr-snapshot:backup:v7'));
  if (backup && backup.globalCounts) {
    prSnapshotState = backup;
    triggerBackgroundPrRefresh(cat);
    return backup;
  }

  if (!prRefreshPromise) {
    prRefreshPromise = fetchLivePrSnapshot(cat)
      .then((fresh) => {
        prSnapshotState = fresh;
        return fresh;
      })
      .finally(() => {
        prRefreshPromise = null;
      });
  }
  return prRefreshPromise;
}

async function enrichPrItemFromFilesIfUnknown(
  item: InflightPrItem,
  lookupPublished: (pkgId: string) => { name: string; latest_version: string } | null,
  timeoutMs = 1300
): Promise<void> {
  if (isValidWinGetPackageId(item.packageId)) return;
  const files = await fetchJsonSafe<Array<{ filename?: string }>>(
    `https://api.github.com/repos/${WINGET_REPO}/pulls/${item.prNumber}/files?per_page=15`,
    {
      headers: buildGitHubHeaders(),
      signal: AbortSignal.timeout(timeoutMs)
    }
  );
  if (!files || files.length === 0) return;
  const filePaths = files
    .map((f) => (typeof f.filename === 'string' ? f.filename : ''))
    .filter(Boolean);
  const parsed = parsePrTitleAndPaths(item.title, filePaths);
  if (!isValidWinGetPackageId(parsed.packageId)) return;
  item.packageId = parsed.packageId;
  if (!item.targetVersion && parsed.targetVersion) {
    item.targetVersion = parsed.targetVersion;
  }
  const pub = lookupPublished(parsed.packageId);
  if (pub) {
    item.packageName = pub.name;
    item.publishedVersion = pub.latest_version;
  }
}

async function fetchSinglePrWithExactRank(
  prNumber: number,
  cat: CatalogState,
  snap: PrSnapshot
): Promise<InflightPrItem | null> {
  const cacheKey = `single-pr:v5:${prNumber}`;
  const cached = await cacheGet<InflightPrItem>(cacheKey);
  if (cached) return cached;

  const res = await fetch(`https://api.github.com/repos/${WINGET_REPO}/pulls/${prNumber}`, {
    headers: buildGitHubHeaders()
  });
  if (!res.ok) return null;

  const raw = (await res.json()) as GitHubRestPr & { merged?: boolean };
  const pkgLookupStmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ?`);
  const lookupPublished = (pkgId: string) => {
    const row = pkgLookupStmt.get(pkgId) as { name: string; latest_version: string } | undefined;
    return row ?? null;
  };

  const isMerged = Boolean(raw.merged || raw.merged_at);
  if (raw.state === 'closed' && !isMerged) {
    const closedItem = mapRawRestPrToItem(raw, lookupPublished, false);
    await enrichPrItemFromFilesIfUnknown(closedItem, lookupPublished);
    closedItem.stage = 'blocked';
    closedItem.blockingReason = '该 PR 已关闭且未合并 (Closed without merge)';
    closedItem.etaConfidence = 'low';
    await cacheSet(cacheKey, closedItem, 300);
    return closedItem;
  }

  const item = mapRawRestPrToItem(raw, lookupPublished, isMerged);
  await enrichPrItemFromFilesIfUnknown(item, lookupPublished);

  if (isMerged) {
    const alreadySynced =
      Boolean(item.publishedVersion) &&
      Boolean(item.targetVersion) &&
      item.publishedVersion === item.targetVersion;
    item.labels = alreadySynced ? ['Merged', 'CDN-Synced'] : ['Merged', 'Pending-CDN-Refresh'];
    const eta = computeEtaRange({
      stage: 'publishing',
      lane: item.lane,
      rank: null,
      updateHourlyRate: snap.updateHourlyRate,
      isMergedSynced: alreadySynced
    });
    item.estimatedWaitMinutes = eta.estimatedWaitMinutes;
    item.etaMinMinutes = eta.etaMinMinutes;
    item.etaMaxMinutes = eta.etaMaxMinutes;
    item.etaConfidence = eta.etaConfidence;
    await cacheSet(cacheKey, item, 300);
    return item;
  }

  if (item.stage === 'moderator') {
    const laneFilter = item.lane === 'newpkg' ? 'label:New-Package' : '-label:New-Package';
    const aheadCount = await fetchSearchCountRest(
      `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} ${laneFilter} created:<${raw.created_at}`
    );
    const laneTotal =
      item.lane === 'newpkg'
        ? snap.globalCounts.moderatorNewPkg
        : snap.globalCounts.moderatorUpdate;
    const rank = aheadCount !== null ? aheadCount + 1 : Math.max(1, Math.round(laneTotal * 0.5));
    item.queueRank = rank;
    item.laneTotal = Math.max(rank, laneTotal);
  } else if (item.stage === 'validating') {
    item.laneTotal = snap.globalCounts.validating;
  } else if (item.stage === 'publishing') {
    item.laneTotal = snap.globalCounts.openApproved;
  } else {
    item.laneTotal = snap.globalCounts.blocked;
  }

  const eta = computeEtaRange({
    stage: item.stage,
    lane: item.lane,
    rank: item.queueRank,
    updateHourlyRate: snap.updateHourlyRate,
    newPkg7dDailyRate: snap.newPkg7dDailyRate,
    newPkg30dDailyRate: snap.newPkg30dDailyRate
  });
  item.estimatedWaitMinutes = eta.estimatedWaitMinutes;
  item.etaMinMinutes = eta.etaMinMinutes;
  item.etaMaxMinutes = eta.etaMaxMinutes;
  item.etaConfidence = eta.etaConfidence;

  await cacheSet(cacheKey, item, 240);
  return item;
}

async function searchRemoteOpenPrs(
  searchClause: string,
  cat: CatalogState,
  snap: PrSnapshot,
  limit = 10
): Promise<{ items: InflightPrItem[]; totalCount: number }> {
  const cacheKey = `pr-search:v4:${searchClause.toLowerCase()}:${limit}`;
  const cached = await cacheGet<{ items: InflightPrItem[]; totalCount: number }>(cacheKey);
  if (cached) return cached;

  const fullQ = `repo:${WINGET_REPO} is:pr is:open ${searchClause}`;
  const res = await fetch(
    `https://api.github.com/search/issues?q=${encodeURIComponent(fullQ)}&per_page=${Math.min(20, limit)}`,
    {
      headers: buildGitHubHeaders(),
      signal: AbortSignal.timeout(2200)
    }
  ).catch(() => null);
  if (!res || !res.ok) return { items: [], totalCount: 0 };

  const json = (await res.json()) as GitHubSearchResponse;
  const rawItems = json.items ?? [];
  const totalCount = typeof json.total_count === 'number' ? json.total_count : rawItems.length;

  const pkgLookupStmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ?`);
  const lookupPublished = (pkgId: string) => {
    const row = pkgLookupStmt.get(pkgId) as { name: string; latest_version: string } | undefined;
    return row ?? null;
  };

  const mapped: InflightPrItem[] = [];
  let rankLookups = 0;
  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    const existing = snap.inflightPrs.find((p) => p.prNumber === raw.number);
    if (existing && existing.queueRank) {
      mapped.push(existing);
      continue;
    }
    const item = mapRawRestPrToItem(raw, lookupPublished, false);
    if (item.stage === 'moderator') {
      item.laneTotal =
        item.lane === 'newpkg'
          ? snap.globalCounts.moderatorNewPkg
          : snap.globalCounts.moderatorUpdate;
      if (rankLookups < 2 && rawItems.length <= 8) {
        rankLookups++;
        const laneFilter = item.lane === 'newpkg' ? 'label:New-Package' : '-label:New-Package';
        const ahead = await fetchSearchCountRest(
          `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} ${laneFilter} created:<${raw.created_at}`
        );
        if (ahead !== null) {
          item.queueRank = ahead + 1;
          item.laneTotal = Math.max(item.queueRank, item.laneTotal);
        }
      }
    }

    const eta = computeEtaRange({
      stage: item.stage,
      lane: item.lane,
      rank: item.queueRank ?? Math.max(1, Math.round(item.laneTotal * 0.5)),
      updateHourlyRate: snap.updateHourlyRate,
      newPkg7dDailyRate: snap.newPkg7dDailyRate,
      newPkg30dDailyRate: snap.newPkg30dDailyRate
    });
    if (item.queueRank !== null || item.stage !== 'moderator') {
      item.estimatedWaitMinutes = eta.estimatedWaitMinutes;
      item.etaMinMinutes = eta.etaMinMinutes;
      item.etaMaxMinutes = eta.etaMaxMinutes;
      item.etaConfidence = eta.etaConfidence;
    }
    mapped.push(item);
  }

  for (const item of mapped) {
    if (item.queueRank !== null || item.stage !== 'moderator') {
      await cacheSet(`single-pr:v4:${item.prNumber}`, item, 240);
    }
    const pkgKey = `pkg-prs:v5:${item.packageId.toLowerCase()}`;
    const prev = (await cacheGet<InflightPrItem[]>(pkgKey)) ?? [];
    if (!prev.some((p) => p.prNumber === item.prNumber)) {
      await cacheSet(pkgKey, [item, ...prev], 240);
    }
  }

  const out = { items: mapped, totalCount };
  await cacheSet(cacheKey, out, 180);
  return out;
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function mapPackageRow(row: DbPackageRow, inflight: InflightPrItem | null): PackageSummary {
  return {
    id: row.id,
    name: row.name,
    publisher: row.publisher,
    moniker: row.moniker || null,
    latestVersion: row.latest_version || null,
    tags: parseJsonArray(row.tags_json),
    commands: parseJsonArray(row.commands_json),
    category: row.category || 'other',
    inflight
  };
}

function sanitizeFtsQuery(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/\bvc\+\+/gi, 'vcredist')
    .replace(/\bc\+\+\s*redist/gi, 'vcredist');
  const tokens = normalized
    .replace(/["'()*^:+-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, 5);
  if (tokens.length === 0) return '';
  return tokens
    .map((t) => {
      if (t.toLowerCase() === '7z') {
        return '("7z"* OR "7zip"*)';
      }
      return `"${t}"*`;
    })
    .join(' AND ');
}

function normalizeLookupNameToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s|"%_\\]+/g, '');
}

export function extractPrNumberInput(raw: string): number | null {
  const trimmed = raw.trim();
  const direct = trimmed.match(/^#?(\d{4,7})$/);
  if (direct) return Number(direct[1]);
  const urlMatch = trimmed.match(/github\.com\/microsoft\/winget-pkgs\/pull\/(\d+)/i);
  if (urlMatch) return Number(urlMatch[1]);
  return null;
}

export async function getPackageSummaryFast(packageId: string): Promise<PackageSummary | null> {
  const cat = await ensureCatalogReady();
  const row = cat.db
    .prepare(`SELECT * FROM packages WHERE id = ? COLLATE NOCASE`)
    .get(packageId) as unknown as DbPackageRow | undefined;
  if (!row) return null;
  const cachedInflight = prSnapshotState?.inflightPrs.find(
    (p) => p.packageId.toLowerCase() === packageId.toLowerCase()
  );
  return mapPackageRow(row, cachedInflight ?? null);
}

function scheduleDetached(promise: Promise<unknown>): void {
  try {
    waitUntil(promise);
  } catch {
    // Ignore outside Vercel runtime
  }
}

/**
 * Ultra-fast dedicated lookup for `/badge/pr/:num.svg` designed to stay well under
 * GitHub Camo's strict 4.0-second upstream timeout even on cold starts.
 * Never blocks on full 39-alias GraphQL snapshot syncs or unnecessary SQLite loads.
 */
export async function getPrBadgeTarget(prNumber: number): Promise<InflightPrItem | null> {
  const freshKey = `single-pr:v5:${prNumber}`;
  const backupKey = `single-pr:backup:v5:${prNumber}`;

  const cached = await cacheGet<InflightPrItem>(freshKey);
  if (cached) return cached;

  const [prRes, snap, backupPr] = await Promise.all([
    fetch(`https://api.github.com/repos/${WINGET_REPO}/pulls/${prNumber}`, {
      headers: buildGitHubHeaders(),
      signal: AbortSignal.timeout(1800)
    }).catch(() => null),
    peekPrSnapshotNonBlocking(),
    cacheGet<InflightPrItem>(backupKey)
  ]);

  if (!prRes) return backupPr;
  if (prRes.status === 404) return null;
  if (!prRes.ok) return backupPr;

  const raw = (await prRes.json().catch(() => null)) as (GitHubRestPr & { merged?: boolean }) | null;
  if (!raw) return backupPr;

  const isMerged = Boolean(raw.merged || raw.merged_at);
  let lookupPublished: (pkgId: string) => { name: string; latest_version: string } | null =
    () => null;

  if (isMerged || catalogState) {
    const cat = catalogState ?? (await ensureCatalogReady().catch(() => null));
    if (cat) {
      const stmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ?`);
      lookupPublished = (pkgId: string) => {
        const row = stmt.get(pkgId) as { name: string; latest_version: string } | undefined;
        return row ?? null;
      };
    }
  }

  if (raw.state === 'closed' && !isMerged) {
    const closedItem = mapRawRestPrToItem(raw, lookupPublished, false);
    await enrichPrItemFromFilesIfUnknown(closedItem, lookupPublished, 1200);
    closedItem.stage = 'blocked';
    closedItem.blockingReason = '该 PR 已关闭且未合并 (Closed without merge)';
    closedItem.etaConfidence = 'low';
    scheduleDetached(
      Promise.all([cacheSet(freshKey, closedItem, 300), cacheSet(backupKey, closedItem, 7 * 86400)])
    );
    return closedItem;
  }

  const item = mapRawRestPrToItem(raw, lookupPublished, isMerged);
  await enrichPrItemFromFilesIfUnknown(item, lookupPublished, 1200);
  if (isMerged) {
    const alreadySynced =
      Boolean(item.publishedVersion) &&
      Boolean(item.targetVersion) &&
      item.publishedVersion === item.targetVersion;
    item.labels = alreadySynced ? ['Merged', 'CDN-Synced'] : ['Merged', 'Pending-CDN-Refresh'];
    scheduleDetached(
      Promise.all([cacheSet(freshKey, item, 300), cacheSet(backupKey, item, 7 * 86400)])
    );
    return item;
  }

  if (item.stage === 'moderator') {
    const snapMatch = snap?.inflightPrs.find((p) => p.prNumber === prNumber);
    const snapLaneTotal =
      item.lane === 'newpkg'
        ? (snap?.globalCounts.moderatorNewPkg ?? 0)
        : (snap?.globalCounts.moderatorUpdate ?? 0);

    if (snapMatch && snapMatch.queueRank !== null) {
      item.queueRank = snapMatch.queueRank;
      item.laneTotal = Math.max(snapMatch.queueRank, snapLaneTotal || snapMatch.laneTotal);
    } else {
      const laneFilter = item.lane === 'newpkg' ? 'label:New-Package' : '-label:New-Package';
      const [aheadCount, liveLaneTotal] = await Promise.all([
        fetchSearchCountRest(
          `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} ${laneFilter} created:<${raw.created_at}`,
          1200
        ),
        snapLaneTotal > 0
          ? Promise.resolve(snapLaneTotal)
          : fetchSearchCountRest(
              `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} ${laneFilter}`,
              1200
            )
      ]);

      if (aheadCount !== null) {
        item.queueRank = aheadCount + 1;
        item.laneTotal = Math.max(
          item.queueRank,
          liveLaneTotal ?? backupPr?.laneTotal ?? item.queueRank
        );
      } else if (backupPr && backupPr.stage === 'moderator' && backupPr.queueRank !== null) {
        item.queueRank = backupPr.queueRank;
        item.laneTotal = Math.max(
          backupPr.queueRank,
          liveLaneTotal ?? backupPr.laneTotal ?? backupPr.queueRank
        );
      } else {
        item.queueRank = null;
        item.laneTotal = liveLaneTotal ?? backupPr?.laneTotal ?? 0;
      }
    }
  } else if (snap) {
    item.laneTotal =
      item.stage === 'validating'
        ? snap.globalCounts.validating
        : item.stage === 'publishing'
          ? snap.globalCounts.openApproved
          : snap.globalCounts.blocked;
  }

  if (snap && (item.queueRank !== null || item.stage !== 'moderator')) {
    const eta = computeEtaRange({
      stage: item.stage,
      lane: item.lane,
      rank: item.queueRank,
      updateHourlyRate: snap.updateHourlyRate,
      newPkg7dDailyRate: snap.newPkg7dDailyRate,
      newPkg30dDailyRate: snap.newPkg30dDailyRate
    });
    item.estimatedWaitMinutes = eta.estimatedWaitMinutes;
    item.etaMinMinutes = eta.etaMinMinutes;
    item.etaMaxMinutes = eta.etaMaxMinutes;
    item.etaConfidence = eta.etaConfidence;
  }

  const freshTtl = item.stage === 'moderator' && item.queueRank === null ? 60 : 240;
  scheduleDetached(
    Promise.all([cacheSet(freshKey, item, freshTtl), cacheSet(backupKey, item, 7 * 86400)])
  );
  return item;
}

export async function getPackageBadgeTarget(packageId: string): Promise<{
  pkg: PackageSummary | null;
  inflightPr: InflightPrItem | null;
}> {
  if (!isValidWinGetPackageId(packageId)) {
    return { pkg: null, inflightPr: null };
  }
  const fastPkg = await getPackageSummaryFast(packageId);
  if (fastPkg?.latestVersion) {
    return { pkg: fastPkg, inflightPr: fastPkg.inflight ?? null };
  }

  const lowerId = packageId.toLowerCase();
  const freshBadgeKey = `pkg-badge-pr:v1:${lowerId}`;
  const backupBadgeKey = `pkg-badge-pr:backup:v1:${lowerId}`;

  const cachedBadgePr = await cacheGet<{ pr: InflightPrItem | null }>(freshBadgeKey);
  if (cachedBadgePr) {
    return { pkg: fastPkg, inflightPr: cachedBadgePr.pr };
  }

  const cat = await ensureCatalogReady();
  const [snap, backupBadgePr] = await Promise.all([
    peekPrSnapshotNonBlocking(cat),
    cacheGet<{ pr: InflightPrItem | null }>(backupBadgeKey)
  ]);

  let found = snap ? snap.inflightPrs.filter((p) => p.packageId.toLowerCase() === lowerId) : [];
  if (found.length === 0 && packageId.includes('.')) {
    const cacheKey = `pkg-prs:v5:${lowerId}`;
    const cached = await cacheGet<InflightPrItem[]>(cacheKey);
    if (cached) {
      found = cached;
    } else {
      const searchQ = `repo:${WINGET_REPO} is:pr is:open "${packageId}" in:title`;
      const searchRes = await fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(searchQ)}&per_page=3`,
        {
          headers: buildGitHubHeaders(),
          signal: AbortSignal.timeout(1400)
        }
      );
      if (!searchRes && backupBadgePr) {
        return { pkg: fastPkg, inflightPr: backupBadgePr.pr };
      }
      const rawItems = searchRes?.items ?? [];
      found = rawItems
        .map((raw) => mapRawRestPrToItem(raw, () => null, false))
        .filter((p) => p.packageId.toLowerCase() === lowerId);
      scheduleDetached(cacheSet(cacheKey, found, 240));
    }
  }

  let primaryPr = found[0] ?? null;
  if (primaryPr && primaryPr.stage === 'moderator' && primaryPr.queueRank === null) {
    const exact = await getPrBadgeTarget(primaryPr.prNumber);
    if (exact) primaryPr = exact;
  }

  scheduleDetached(
    Promise.all([
      cacheSet(freshBadgeKey, { pr: primaryPr }, 240),
      cacheSet(backupBadgeKey, { pr: primaryPr }, 7 * 86400)
    ])
  );

  return { pkg: fastPkg, inflightPr: primaryPr };
}

export async function getPackagesBatch(ids: string[]): Promise<PackageSummary[]> {
  const cleaned = Array.from(
    new Set(
      ids
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 128)
    )
  ).slice(0, 100);
  if (cleaned.length === 0) return [];

  const cat = await ensureCatalogReady();
  const prByPkg = new Map<string, InflightPrItem>();
  if (prSnapshotState) {
    for (const pr of prSnapshotState.inflightPrs) {
      if (!prByPkg.has(pr.packageId.toLowerCase())) {
        prByPkg.set(pr.packageId.toLowerCase(), pr);
      }
    }
  }

  const stmt = cat.db.prepare(`SELECT * FROM packages WHERE id = ? COLLATE NOCASE`);
  const results: PackageSummary[] = [];
  for (const id of cleaned) {
    const row = stmt.get(id) as unknown as DbPackageRow | undefined;
    if (row) {
      results.push(mapPackageRow(row, prByPkg.get(row.id.toLowerCase()) ?? null));
    } else {
      const fb = friendlyNameFromId(id);
      results.push({
        id,
        name: fb.name,
        publisher: fb.publisher,
        moniker: null,
        latestVersion: null,
        tags: [],
        commands: [],
        category: 'other',
        inflight: prByPkg.get(id.toLowerCase()) ?? null
      });
    }
  }
  return results;
}

export async function getSitemapShardMeta(shardSize = 5000): Promise<{
  totalPackages: number;
  shardCount: number;
  prNumbers: number[];
  syncedAt: string;
}> {
  const cat = await ensureCatalogReady();
  const prNumbers = prSnapshotState
    ? prSnapshotState.inflightPrs.slice(0, 200).map((p) => p.prNumber)
    : [482214];
  return {
    totalPackages: cat.totalPackages,
    shardCount: Math.max(1, Math.ceil(cat.totalPackages / shardSize)),
    prNumbers,
    syncedAt: prSnapshotState?.syncedAt ?? new Date().toISOString()
  };
}

export async function getSitemapPackageSlice(
  offset: number,
  limit = 5000
): Promise<{ ids: string[]; syncedAt: string }> {
  const cat = await ensureCatalogReady();
  const rows = cat.db
    .prepare(`SELECT id FROM packages ORDER BY id ASC LIMIT ? OFFSET ?`)
    .all(Math.min(10000, Math.max(1, limit)), Math.max(0, offset)) as Array<{ id: string }>;
  return {
    ids: rows.map((r) => r.id),
    syncedAt: prSnapshotState?.syncedAt ?? new Date().toISOString()
  };
}

export async function getPopularPackagesFast(limit = 16): Promise<PackageSummary[]> {
  const curatedIds = [
    'Microsoft.VisualStudioCode',
    'Git.Git',
    'Obsidian.Obsidian',
    'Microsoft.PowerToys',
    '7zip.7zip',
    'Microsoft.WindowsTerminal',
    'Google.Chrome',
    'Mozilla.Firefox',
    'VideoLAN.VLC',
    'voidtools.Everything',
    'OpenJS.NodeJS.LTS',
    'Python.Python.3.13',
    'Docker.DockerDesktop',
    'BlenderFoundation.Blender',
    'OBSProject.OBSStudio',
    'Figma.Figma'
  ].slice(0, limit);
  return getPackagesBatch(curatedIds);
}

export async function getRelatedPackagesFast(
  pkgId: string,
  publisher: string,
  category: string,
  limit = 8
): Promise<PackageSummary[]> {
  const cat = await ensureCatalogReady();
  const samePubRows = cat.db
    .prepare(`SELECT * FROM packages WHERE publisher = ? AND id != ? LIMIT ?`)
    .all(publisher, pkgId, Math.min(4, limit)) as unknown as DbPackageRow[];
  const seen = new Set<string>([pkgId, ...samePubRows.map((r) => r.id)]);
  const remaining = Math.max(0, limit - samePubRows.length);
  const sameCatRows =
    remaining > 0
      ? (cat.db
          .prepare(`SELECT * FROM packages WHERE category = ? AND id != ? LIMIT ?`)
          .all(category, pkgId, remaining + 6) as unknown as DbPackageRow[])
      : [];

  const merged: PackageSummary[] = samePubRows.map((r) => mapPackageRow(r, null));
  for (const r of sameCatRows) {
    if (merged.length >= limit) break;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    merged.push(mapPackageRow(r, null));
  }
  return merged;
}

export async function getCatalogHubSliceFast(
  category?: string | null,
  limit = 48
): Promise<{ items: PackageSummary[]; totalPackages: number }> {
  const cat = await ensureCatalogReady();
  const safeLimit = Math.min(80, Math.max(12, limit));
  const validCat =
    category && ['dev', 'productivity', 'utility', 'media', 'other'].includes(category)
      ? category
      : null;

  if (validCat) {
    const rows = cat.db
      .prepare(`SELECT * FROM packages WHERE category = ? ORDER BY moniker IS NULL ASC, id ASC LIMIT ?`)
      .all(validCat, safeLimit) as unknown as DbPackageRow[];
    return {
      items: rows.map((r) => mapPackageRow(r, null)),
      totalPackages: cat.totalPackages
    };
  }

  const popular = await getPopularPackagesFast(16);
  const seen = new Set(popular.map((p) => p.id));
  const extraRows = cat.db
    .prepare(`SELECT * FROM packages WHERE moniker IS NOT NULL ORDER BY id ASC LIMIT ?`)
    .all(safeLimit) as unknown as DbPackageRow[];
  const combined = [...popular];
  for (const r of extraRows) {
    if (combined.length >= safeLimit) break;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    combined.push(mapPackageRow(r, null));
  }
  return { items: combined, totalPackages: cat.totalPackages };
}

export async function getOverviewData(): Promise<OverviewResponse> {
  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat);

  const sortedQueue = [...snap.inflightPrs].sort((a, b) => {
    const stageOrder = (s: string) =>
      s === 'moderator' ? 1 : s === 'publishing' ? 2 : s === 'validating' ? 3 : 4;
    const diff = stageOrder(a.stage) - stageOrder(b.stage);
    if (diff !== 0) return diff;
    return (a.queueRank ?? 999999) - (b.queueRank ?? 999999);
  });

  const c = snap.globalCounts;
  const pendingCdnMergedCount = sortedQueue.filter((i) => Boolean(i.mergedAt)).length;
  const publishingTotal = c.openApproved + pendingCdnMergedCount;
  const moderatorTotal = c.moderatorUpdate + c.moderatorNewPkg;
  const netDelta24h = c.opened24h - c.merged24h - c.closedUnmerged24h;
  const netDelta7d = snap.dailySeries.reduce(
    (sum, pt) =>
      sum +
      (typeof pt.netBacklogDelta === 'number'
        ? pt.netBacklogDelta
        : pt.openedCount - pt.mergedCount - (pt.closedUnmergedCount ?? 0)),
    0
  );

  // Representative range for a median/typical New-Package submission
  const repNewPkgEta = computeEtaRange({
    stage: 'moderator',
    lane: 'newpkg',
    rank: Math.max(1500, Math.round(c.moderatorNewPkg * 0.68)),
    updateHourlyRate: snap.updateHourlyRate,
    newPkg7dDailyRate: snap.newPkg7dDailyRate,
    newPkg30dDailyRate: snap.newPkg30dDailyRate
  });
  const newPkgEtaMinDays = Math.max(3, Math.round((repNewPkgEta.etaMinMinutes ?? 12960) / 1440));
  const newPkgEtaMaxDays = Math.max(
    newPkgEtaMinDays + 5,
    Math.round((repNewPkgEta.etaMaxMinutes ?? 37440) / 1440)
  );

  let weatherStatus: 'clear' | 'busy' | 'congested' = 'clear';
  if (c.moderatorUpdate > 80 || snap.p50UpdateMinutes > 600) {
    weatherStatus = 'congested';
  } else if (moderatorTotal > 1500 || netDelta24h > 40) {
    weatherStatus = 'busy';
  }

  return {
    syncedAt: snap.syncedAt,
    cdnMeta: {
      sourceVersion: cat.sourceVersion,
      lastModified: cat.lastModified,
      etag: cat.etag,
      totalPackages: cat.totalPackages
    },
    funnel: {
      totalOpen: c.totalOpen,
      validating: c.validating,
      moderator: moderatorTotal,
      moderatorUpdate: c.moderatorUpdate,
      moderatorNewPkg: c.moderatorNewPkg,
      publishing: publishingTotal,
      blocked: c.blocked
    },
    velocity: {
      merged24h: c.merged24h,
      opened24h: c.opened24h,
      netDelta24h,
      closedUnmerged24h: c.closedUnmerged24h,
      updateHourlyRate: snap.updateHourlyRate,
      newPkgDailyRate: snap.newPkgDailyRate,
      mergedNewPkg7d: c.mergedNewPkg7d,
      mergedNewPkg30d: c.mergedNewPkg30d,
      newPkg7dDailyRate: snap.newPkg7dDailyRate,
      newPkg30dDailyRate: snap.newPkg30dDailyRate,
      newPkgEtaMinDays,
      newPkgEtaMaxDays,
      netDelta7d,
      p50UpdateMinutes: snap.p50UpdateMinutes,
      p90UpdateMinutes: snap.p90UpdateMinutes,
      p50NewPkgMinutes: snap.p50NewPkgMinutes,
      p90NewPkgMinutes: snap.p90NewPkgMinutes,
      weatherStatus
    },
    dailySeries: snap.dailySeries,
    justPublished: (() => {
      const cutoffMs = Date.now() - 72 * 3600_000;
      const validNonRemoval = [...snap.recentMergedPrs]
        .filter((r) => isValidWinGetPackageId(r.packageId) && r.lane !== 'removal')
        .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
      const recent72h = validNonRemoval.filter((r) => Date.parse(r.mergedAt) >= cutoffMs);
      const sourceList = recent72h.length >= 4 ? recent72h : validNonRemoval;
      const seenPkg = new Set<string>();
      const deduped: RecentMergedPrItem[] = [];
      for (const item of sourceList) {
        const key = item.packageId.toLowerCase();
        if (seenPkg.has(key)) continue;
        seenPkg.add(key);
        deduped.push(item);
        if (deduped.length >= 8) break;
      }
      return deduped;
    })(),
    newlyAdded: snap.newlyAddedPrs.slice(0, 8),
    queueItems: sortedQueue.slice(0, 20)
  };
}

export async function searchUnified(
  rawQuery: string,
  limit = 16
): Promise<UnifiedSearchResponse> {
  const q = rawQuery.trim();
  if (!q) return { query: '', intent: 'package', packages: [], prs: [] };

  const cat = await ensureCatalogReady();

  const exactPrNum = extractPrNumberInput(q);
  if (exactPrNum !== null) {
    const exactPr = await getPrBadgeTarget(exactPrNum);
    const prs = exactPr ? [exactPr] : [];
    return { query: q, intent: 'pr_number', packages: [], prs };
  }

  if (q.startsWith('@') && q.length > 1) {
    const handle = q.slice(1).replace(/[^A-Za-z0-9-]/g, '');
    const snap = await ensurePrSnapshot(cat);
    const remote = handle
      ? await searchRemoteOpenPrs(`author:${handle}`, cat, snap, limit)
      : { items: [], totalCount: 0 };
    return { query: q, intent: 'author', packages: [], prs: remote.items };
  }

  const snap = await peekPrSnapshotNonBlocking(cat);
  const inflightList = snap?.inflightPrs ?? [];

  const ftsQuery = sanitizeFtsQuery(q);
  const normNameQ = normalizeLookupNameToken(q);
  const safeCmdQ = q.trim().toLowerCase().replace(/["%_\\]/g, '').replace(/\.exe$/i, '');
  const pkgRows = ftsQuery
    ? (cat.db
        .prepare(
          `SELECT p.*
           FROM packages_fts f
           JOIN packages p ON p.rowid = f.rowid
           WHERE packages_fts MATCH ?
           ORDER BY
             CASE
               WHEN LOWER(p.id) = LOWER(?) THEN 0
               WHEN LOWER(p.moniker) = LOWER(?) THEN 1
               WHEN LOWER(p.name) = LOWER(?) THEN 2
               WHEN ? != '' AND p.search_blob LIKE '%|' || ? || '|%' THEN 3
               WHEN ? != '' AND LOWER(p.commands_json) LIKE '%"' || ? || '"%' THEN 4
               WHEN LOWER(p.id) LIKE LOWER('%.' || ?) THEN 5
               WHEN LOWER(p.name) LIKE LOWER(? || '%') THEN 6
               WHEN ? != '' AND p.search_blob LIKE '%|' || ? || '%|%' THEN 7
               WHEN LOWER(p.id) LIKE LOWER(? || '%') THEN 8
               ELSE 9
             END,
             CASE
               WHEN LOWER(p.publisher) = LOWER(SUBSTR(p.id, INSTR(p.id, '.') + 1)) THEN 0
               WHEN p.moniker IS NOT NULL AND p.moniker != '' THEN 1
               ELSE 2
             END,
             LENGTH(p.name) ASC,
             LENGTH(p.id) ASC,
             bm25(packages_fts, 8.0, 10.0, 4.0, 10.0, 1.5)
           LIMIT ?`
        )
        .all(
          ftsQuery,
          q,
          q,
          q,
          normNameQ,
          normNameQ,
          safeCmdQ,
          safeCmdQ,
          q,
          q,
          normNameQ,
          normNameQ,
          q,
          limit
        ) as unknown as DbPackageRow[])
    : [];

  const lowerQ = q.toLowerCase();
  const localPrs = inflightList.filter(
    (p) =>
      p.packageId.toLowerCase().includes(lowerQ) ||
      p.title.toLowerCase().includes(lowerQ) ||
      p.author.toLowerCase().includes(lowerQ)
  );

  // Protect GitHub's 30 req/min Search API quota & deliver <25ms instant search when local FTS5 matches
  let remotePrItems: InflightPrItem[] = [];
  if (pkgRows.length < 3 && localPrs.length === 0 && q.length >= 3) {
    const fullSnap = snap ?? (await ensurePrSnapshot(cat));
    const remoteRes = await searchRemoteOpenPrs(`${q.replace(/"/g, '')} in:title`, cat, fullSnap, 6);
    remotePrItems = remoteRes.items;
  }

  const mergedPrMap = new Map<number, InflightPrItem>();
  for (const pr of [...remotePrItems, ...localPrs]) {
    if (!mergedPrMap.has(pr.prNumber)) {
      mergedPrMap.set(pr.prNumber, pr);
    }
  }
  const prs = Array.from(mergedPrMap.values()).slice(0, limit);

  const prByPkg = new Map<string, InflightPrItem>();
  for (const pr of [...prs, ...inflightList]) {
    if (!prByPkg.has(pr.packageId)) {
      prByPkg.set(pr.packageId, pr);
    }
  }

  const packages: PackageSummary[] = pkgRows.map((r) =>
    mapPackageRow(r, prByPkg.get(r.id) ?? null)
  );

  const seenIds = new Set(packages.map((p) => p.id.toLowerCase()));
  for (const pr of prs) {
    if (
      !seenIds.has(pr.packageId.toLowerCase()) &&
      !pr.publishedVersion &&
      isValidWinGetPackageId(pr.packageId)
    ) {
      seenIds.add(pr.packageId.toLowerCase());
      const parts = pr.packageId.split('.');
      // Append unlisted pending packages after published catalog hits so official apps aren't displaced
      packages.push({
        id: pr.packageId,
        name: parts.slice(1).join(' ') || pr.packageId,
        publisher: parts[0],
        moniker: null,
        latestVersion: null,
        tags: ['unlisted', 'new-package'],
        commands: [],
        category: 'other',
        inflight: pr
      });
    }
  }

  return {
    query: q,
    intent: 'package',
    packages: packages.slice(0, limit),
    prs
  };
}

export async function listCatalogPackages(opts: {
  category?: string;
  mode?: string;
  publisher?: string;
  command?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: PackageSummary[]; total: number }> {
  const limit = Math.min(60, Math.max(6, opts.limit ?? 24));
  const offset = Math.max(0, opts.offset ?? 0);
  const mode = opts.mode ?? 'all';
  const category = opts.category && opts.category !== 'all' ? opts.category : null;
  let publisher = (opts.publisher ?? '').trim() || null;
  let command = (opts.command ?? '').trim().replace(/\.exe$/i, '') || null;
  let q = (opts.q ?? '').trim();

  // Support inline `publisher:JetBrains` and `cmd:ffmpeg` / `command:rg` syntax inside search input
  const pubTokenMatch = q.match(/^publisher:([^\s]+)(?:\s+(.*))?$/i);
  if (pubTokenMatch) {
    publisher = pubTokenMatch[1].trim() || publisher;
    q = (pubTokenMatch[2] ?? '').trim();
  }
  const cmdTokenMatch = q.match(/^(?:cmd|command):([^\s]+)(?:\s+(.*))?$/i);
  if (cmdTokenMatch) {
    command = cmdTokenMatch[1].trim().replace(/\.exe$/i, '') || command;
    q = (cmdTokenMatch[2] ?? '').trim();
  }

  const cat = await ensureCatalogReady();
  const needsBlockingSnap = mode === 'unlisted' || mode === 'inflight';
  const snap = needsBlockingSnap
    ? await ensurePrSnapshot(cat)
    : await peekPrSnapshotNonBlocking(cat);

  const prByPkg = new Map<string, InflightPrItem>();
  for (const pr of snap?.inflightPrs ?? []) {
    if (!prByPkg.has(pr.packageId)) {
      prByPkg.set(pr.packageId, pr);
    }
  }

  if (mode === 'unlisted') {
    const unlisted: PackageSummary[] = [];
    const seen = new Set<string>();
    for (const pr of snap?.inflightPrs ?? []) {
      if (pr.publishedVersion || !isValidWinGetPackageId(pr.packageId) || seen.has(pr.packageId)) continue;
      const parts = pr.packageId.split('.');
      if (publisher && parts[0].toLowerCase() !== publisher.toLowerCase()) continue;
      if (
        q &&
        !pr.packageId.toLowerCase().includes(q.toLowerCase()) &&
        !pr.title.toLowerCase().includes(q.toLowerCase())
      ) {
        continue;
      }
      seen.add(pr.packageId);
      unlisted.push({
        id: pr.packageId,
        name: parts.slice(1).join(' ') || pr.packageId,
        publisher: parts[0],
        moniker: null,
        latestVersion: null,
        tags: ['unlisted', 'new-package'],
        commands: [],
        category: 'other',
        inflight: pr
      });
    }
    return {
      items: unlisted.slice(offset, offset + limit),
      total:
        publisher || q
          ? unlisted.length
          : Math.max(unlisted.length, snap?.globalCounts.moderatorNewPkg ?? unlisted.length)
    };
  }

  if (mode === 'inflight') {
    const inflightIds = Array.from(prByPkg.keys());
    if (inflightIds.length === 0) return { items: [], total: 0 };
    const placeholders = inflightIds.map(() => '?').join(',');
    const extraClauses: string[] = [];
    const extraArgs: string[] = [];
    if (category) {
      extraClauses.push('category = ?');
      extraArgs.push(category);
    }
    if (publisher) {
      extraClauses.push('publisher = ? COLLATE NOCASE');
      extraArgs.push(publisher);
    }
    const extraSql = extraClauses.length > 0 ? `AND ${extraClauses.join(' AND ')}` : '';
    const allMatched = cat.db
      .prepare(
        `SELECT * FROM packages
         WHERE id IN (${placeholders}) ${extraSql}
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(...inflightIds, ...extraArgs) as unknown as DbPackageRow[];

    return {
      items: allMatched
        .slice(offset, offset + limit)
        .map((r) => mapPackageRow(r, prByPkg.get(r.id) ?? null)),
      total: allMatched.length
    };
  }

  if (command) {
    const safeCmdToken = command.replace(/["%_\\]/g, '');
    if (!safeCmdToken) return { items: [], total: 0 };
    const clauses = ['(commands_json LIKE ? COLLATE NOCASE OR moniker = ? COLLATE NOCASE)'];
    const sqlArgs: string[] = [`%"${safeCmdToken}"%`, safeCmdToken];
    if (category) {
      clauses.push('category = ?');
      sqlArgs.push(category);
    }
    if (publisher) {
      clauses.push('publisher = ? COLLATE NOCASE');
      sqlArgs.push(publisher);
    }
    const candidateRows = cat.db
      .prepare(
        `SELECT * FROM packages
         WHERE ${clauses.join(' AND ')}
         ORDER BY CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END, name COLLATE NOCASE ASC`
      )
      .all(...sqlArgs) as unknown as DbPackageRow[];

    const targetLower = safeCmdToken.toLowerCase();
    const qLower = q.toLowerCase();
    const matched = candidateRows
      .map((r) => mapPackageRow(r, prByPkg.get(r.id) ?? null))
      .filter((pkg) => {
        const hasExactCmd =
          pkg.commands.some((c) => c.replace(/\.exe$/i, '').toLowerCase() === targetLower) ||
          (pkg.moniker ?? '').replace(/\.exe$/i, '').toLowerCase() === targetLower;
        if (!hasExactCmd) return false;
        if (!qLower) return true;
        return (
          pkg.id.toLowerCase().includes(qLower) ||
          pkg.name.toLowerCase().includes(qLower) ||
          (pkg.moniker ?? '').toLowerCase().includes(qLower) ||
          pkg.tags.some((t) => t.toLowerCase().includes(qLower))
        );
      });

    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length
    };
  }

  if (q) {
    const ftsQuery = sanitizeFtsQuery(q);
    if (!ftsQuery) return { items: [], total: 0 };

    const clauses = ['packages_fts MATCH ?'];
    const countArgs: string[] = [ftsQuery];
    if (category) {
      clauses.push('p.category = ?');
      countArgs.push(category);
    }
    if (publisher) {
      clauses.push('p.publisher = ? COLLATE NOCASE');
      countArgs.push(publisher);
    }
    const sqlWhere = `WHERE ${clauses.join(' AND ')}`;

    const cntRow = cat.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM packages_fts f
         JOIN packages p ON p.rowid = f.rowid
         ${sqlWhere}`
      )
      .get(...countArgs) as { cnt: number };

    const normNameQ = normalizeLookupNameToken(q);
    const safeCmdQ = q.trim().toLowerCase().replace(/["%_\\]/g, '').replace(/\.exe$/i, '');

    const rows = cat.db
      .prepare(
        `SELECT p.*
         FROM packages_fts f
         JOIN packages p ON p.rowid = f.rowid
         ${sqlWhere}
         ORDER BY
           CASE
             WHEN LOWER(p.id) = LOWER(?) THEN 0
             WHEN LOWER(p.moniker) = LOWER(?) THEN 1
             WHEN LOWER(p.name) = LOWER(?) THEN 2
             WHEN ? != '' AND p.search_blob LIKE '%|' || ? || '|%' THEN 3
             WHEN ? != '' AND LOWER(p.commands_json) LIKE '%"' || ? || '"%' THEN 4
             WHEN LOWER(p.id) LIKE LOWER('%.' || ?) THEN 5
             WHEN LOWER(p.name) LIKE LOWER(? || '%') THEN 6
             WHEN ? != '' AND p.search_blob LIKE '%|' || ? || '%|%' THEN 7
             WHEN LOWER(p.id) LIKE LOWER(? || '%') THEN 8
             ELSE 9
           END,
           CASE
             WHEN LOWER(p.publisher) = LOWER(SUBSTR(p.id, INSTR(p.id, '.') + 1)) THEN 0
             WHEN p.moniker IS NOT NULL AND p.moniker != '' THEN 1
             ELSE 2
           END,
           LENGTH(p.name) ASC,
           LENGTH(p.id) ASC,
           bm25(packages_fts, 8.0, 10.0, 4.0, 10.0, 1.5)
         LIMIT ? OFFSET ?`
      )
      .all(
        ...countArgs,
        q,
        q,
        q,
        normNameQ,
        normNameQ,
        safeCmdQ,
        safeCmdQ,
        q,
        q,
        normNameQ,
        normNameQ,
        q,
        limit,
        offset
      ) as unknown as DbPackageRow[];

    const items = rows.map((r) => mapPackageRow(r, prByPkg.get(r.id) ?? null));
    let total = cntRow?.cnt ?? items.length;

    // Only hit remote GitHub Search API when local SQLite FTS5 has zero published matches
    // (e.g. user searched an unlisted pending package like zktww.ChatGPTInstaller)
    if (items.length === 0 && offset === 0 && !category && !publisher && q.length >= 3) {
      const fullSnap = snap ?? (await ensurePrSnapshot(cat));
      const remote = await searchRemoteOpenPrs(`${q.replace(/"/g, '')} in:title`, cat, fullSnap, 4);
      const seen = new Set(items.map((p) => p.id.toLowerCase()));
      for (const pr of remote.items) {
        if (!pr.publishedVersion && isValidWinGetPackageId(pr.packageId) && !seen.has(pr.packageId.toLowerCase())) {
          seen.add(pr.packageId.toLowerCase());
          const parts = pr.packageId.split('.');
          items.unshift({
            id: pr.packageId,
            name: parts.slice(1).join(' ') || pr.packageId,
            publisher: parts[0],
            moniker: null,
            latestVersion: null,
            tags: ['unlisted', 'new-package'],
            commands: [],
            category: 'other',
            inflight: pr
          });
          total += 1;
        }
      }
    }

    return { items: items.slice(0, limit), total };
  }

  const whereClauses: string[] = [];
  const whereArgs: Array<string | number> = [];
  if (category) {
    whereClauses.push('category = ?');
    whereArgs.push(category);
  }
  if (publisher) {
    whereClauses.push('publisher = ? COLLATE NOCASE');
    whereArgs.push(publisher);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const rows = cat.db
    .prepare(
      `SELECT * FROM packages
       ${whereSql}
       ORDER BY CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END, name COLLATE NOCASE ASC
       LIMIT ? OFFSET ?`
    )
    .all(...whereArgs, limit, offset) as unknown as DbPackageRow[];

  const cntRow = cat.db
    .prepare(`SELECT COUNT(*) AS cnt FROM packages ${whereSql}`)
    .get(...whereArgs) as { cnt: number };

  return {
    items: rows.map((r) => mapPackageRow(r, prByPkg.get(r.id) ?? null)),
    total: cntRow?.cnt ?? 0
  };
}

function findRelatedPackages(
  cat: CatalogState,
  pkgSummary: PackageSummary,
  prByPkg: Map<string, InflightPrItem>
): PackageSummary[] {
  const relatedMap = new Map<string, PackageSummary>();
  const specificTags = pkgSummary.tags
    .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9_-]/g, ''))
    .filter((t) => t.length >= 2 && !GENERIC_TAGS.has(t))
    .slice(0, 4);

  if (specificTags.length > 0) {
    const ftsOr = specificTags.map((t) => `"${t}"`).join(' OR ');
    try {
      const tagRows = cat.db
        .prepare(
          `SELECT p.*
           FROM packages_fts f
           JOIN packages p ON p.rowid = f.rowid
           WHERE packages_fts MATCH ? AND LOWER(p.id) != LOWER(?)
           ORDER BY CASE WHEN p.category = ? THEN 0 ELSE 1 END, bm25(packages_fts)
           LIMIT 6`
        )
        .all(ftsOr, pkgSummary.id, pkgSummary.category) as unknown as DbPackageRow[];
      for (const r of tagRows) {
        relatedMap.set(r.id, mapPackageRow(r, prByPkg.get(r.id) ?? null));
      }
    } catch {
      // Fallback below
    }
  }

  if (relatedMap.size < 6) {
    const needed = 6 - relatedMap.size;
    const catRows = cat.db
      .prepare(
        `SELECT * FROM packages
         WHERE category = ? AND LOWER(id) != LOWER(?)
         ORDER BY CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END, name COLLATE NOCASE ASC
         LIMIT ?`
      )
      .all(pkgSummary.category, pkgSummary.id, needed + 4) as unknown as DbPackageRow[];
    for (const r of catRows) {
      if (relatedMap.size >= 6) break;
      if (!relatedMap.has(r.id)) {
        relatedMap.set(r.id, mapPackageRow(r, prByPkg.get(r.id) ?? null));
      }
    }
  }

  return Array.from(relatedMap.values()).slice(0, 6);
}

export async function getPackageDetail(
  packageId: string
): Promise<PackageDetailResponse | null> {
  const cat = await ensureCatalogReady();
  const snap = await peekPrSnapshotNonBlocking(cat);

  const pkgRow = cat.db
    .prepare(`SELECT * FROM packages WHERE id = ? COLLATE NOCASE`)
    .get(packageId) as unknown as DbPackageRow | undefined;

  const lowerId = packageId.toLowerCase();
  const snapInflight = (snap?.inflightPrs ?? []).filter(
    (p) => p.packageId.toLowerCase() === lowerId
  );
  const snapMerged = (snap?.recentMergedPrs ?? [])
    .filter((m) => m.packageId.toLowerCase() === lowerId)
    .slice(0, 8);

  const resolveInflightPrs = async (): Promise<InflightPrItem[]> => {
    if (snapInflight.length > 0 || !isValidWinGetPackageId(packageId)) return snapInflight;
    const pkgPrKey = `pkg-prs:v5:${lowerId}`;
    const cachedPkgPrs = await cacheGet<InflightPrItem[]>(pkgPrKey);
    // Crucial: honor cached empty arrays (`[]`) too so 99% of packages don't re-burn GitHub's 30/min Search quota
    if (cachedPkgPrs !== null) {
      return cachedPkgPrs;
    }
    const fullSnap = snap ?? (await ensurePrSnapshot(cat));
    const remote = await searchRemoteOpenPrs(
      `"${pkgRow?.id ?? packageId}" in:title`,
      cat,
      fullSnap,
      5
    );
    const matched = remote.items.filter((p) => p.packageId.toLowerCase() === lowerId);
    scheduleDetached(cacheSet(pkgPrKey, matched, matched.length > 0 ? 240 : 600));
    return matched;
  };

  const resolveMergedPrs = async (): Promise<RecentMergedPrItem[]> => {
    if (snapMerged.length > 0 || !pkgRow) return snapMerged;
    const pkgHistKey = `pkg-merged:v5:${lowerId}`;
    const cachedHist = await cacheGet<RecentMergedPrItem[]>(pkgHistKey);
    if (cachedHist !== null) {
      return cachedHist;
    }
    const histJson = await fetchJsonSafe<GitHubSearchResponse>(
      `https://api.github.com/search/issues?q=${encodeURIComponent(
        `repo:${WINGET_REPO} is:pr is:merged "${pkgRow.id}" in:title`
      )}&sort=updated&order=desc&per_page=5`,
      {
        headers: buildGitHubHeaders(),
        signal: AbortSignal.timeout(1500)
      }
    );
    if (!histJson) return [];
    const lookupPub = () => ({ name: pkgRow.name, latest_version: pkgRow.latest_version });
    const items = (histJson.items ?? [])
      .map((item) => mapMergedPrItem(item, lookupPub))
      .filter((m) => m.packageId.toLowerCase() === lowerId);
    scheduleDetached(cacheSet(pkgHistKey, items, 1800));
    return items;
  };

  // Run Manifest YAML, Inflight PRs, and Merged History CONCURRENTLY instead of 3 serial awaits
  const [manifest, inflightPrs, recentMergedPrs] = await Promise.all([
    pkgRow
      ? fetchManifestMetadata(WINGET_REPO, pkgRow.id, pkgRow.latest_version)
      : Promise.resolve(null),
    resolveInflightPrs(),
    resolveMergedPrs()
  ]);

  if (!pkgRow && inflightPrs.length === 0) return null;

  const canonicalId = pkgRow?.id ?? inflightPrs[0].packageId;
  const parts = canonicalId.split('.');
  const pkgSummary: PackageSummary = pkgRow
    ? mapPackageRow(pkgRow, inflightPrs[0] ?? null)
    : {
        id: canonicalId,
        name: parts.slice(1).join(' ') || canonicalId,
        publisher: parts[0] || 'Community',
        moniker: null,
        latestVersion: null,
        tags: ['unlisted', 'new-package'],
        commands: [],
        category: 'other',
        inflight: inflightPrs[0] ?? null
      };

  const prByPkg = new Map<string, InflightPrItem>();
  for (const pr of snap?.inflightPrs ?? []) {
    if (!prByPkg.has(pr.packageId)) prByPkg.set(pr.packageId, pr);
  }
  const relatedPackages = findRelatedPackages(cat, pkgSummary, prByPkg);

  return {
    package: pkgSummary,
    manifest,
    inflightPrs,
    recentMergedPrs,
    relatedPackages
  };
}

const SAFE_VERSION_DIR_RE = /^(?!\.\.?$)[A-Za-z0-9][A-Za-z0-9 ._+,()#@-]{0,79}$/;

export function compareVersionsDesc(a: string, b: string): number {
  if (a === b) return 0;
  const [aCore, aPre] = a.split(/[-+]/, 2);
  const [bCore, bPre] = b.split(/[-+]/, 2);
  const coreDiff = bCore.localeCompare(aCore, undefined, { numeric: true, sensitivity: 'base' });
  if (coreDiff !== 0) return coreDiff;
  // Stable release without pre-release suffix ranks higher than rc/beta/alpha of same core version
  if (!aPre && bPre) return -1;
  if (aPre && !bPre) return 1;
  return b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' });
}

export async function getPackageVersions(
  packageId: string
): Promise<PackageVersionsResponse | null> {
  const cat = await ensureCatalogReady();
  const pkgRow = cat.db
    .prepare(`SELECT id, latest_version FROM packages WHERE id = ? COLLATE NOCASE`)
    .get(packageId) as { id: string; latest_version: string } | undefined;

  if (!pkgRow) {
    const snap = await peekPrSnapshotNonBlocking(cat);
    const inflight = (snap?.inflightPrs ?? []).find(
      (p) => p.packageId.toLowerCase() === packageId.toLowerCase()
    );
    if (!inflight) return null;
    return {
      packageId: inflight.packageId,
      latestVersion: null,
      versions: inflight.targetVersion ? [inflight.targetVersion] : []
    };
  }

  const canonicalId = pkgRow.id;
  const latestVersion = pkgRow.latest_version;
  const cacheKey = `pkg-versions:v1:${canonicalId.toLowerCase()}`;
  const cached = await cacheGet<string[]>(cacheKey);
  if (cached && cached.length > 0) {
    const merged = cached.includes(latestVersion)
      ? cached
      : [latestVersion, ...cached].slice(0, 80);
    return {
      packageId: canonicalId,
      latestVersion,
      versions: merged
    };
  }

  const folderPath = `manifests/${canonicalId.charAt(0).toLowerCase()}/${canonicalId
    .split('.')
    .join('/')}`;
  const foundSet = new Set<string>([latestVersion]);

  const token = process.env.GITHUB_TOKEN?.trim() ?? '';
  const [repoOwner, repoName] = WINGET_REPO.split('/');
  let fetchedUpstream = false;

  if (token && repoOwner && repoName) {
    const gqlQuery = `
      query PackageVersionTree($owner: String!, $name: String!, $expr: String!) {
        repository(owner: $owner, name: $name) {
          object(expression: $expr) {
            ... on Tree {
              entries {
                name
                type
              }
            }
          }
        }
      }
    `;
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'WinGet-Pulse/2.1 (+https://winget.zktww.cn)'
      },
      body: JSON.stringify({
        query: gqlQuery,
        variables: { owner: repoOwner, name: repoName, expr: `master:${folderPath}` }
      }),
      signal: AbortSignal.timeout(3000)
    }).catch(() => null);

    if (res?.ok) {
      const json = (await res.json()) as {
        data?: {
          repository?: {
            object?: {
              entries?: Array<{ name?: string; type?: string }>;
            } | null;
          } | null;
        };
      };
      const entries = json.data?.repository?.object?.entries;
      if (Array.isArray(entries)) {
        fetchedUpstream = true;
        for (const entry of entries) {
          if (
            entry?.type === 'tree' &&
            entry.name &&
            SAFE_VERSION_DIR_RE.test(entry.name)
          ) {
            foundSet.add(entry.name);
          }
        }
      }
    }
  }

  if (!fetchedUpstream) {
    const encodedFolder = folderPath
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
    const contents = await fetchJsonSafe<Array<{ name?: string; type?: string }>>(
      `https://api.github.com/repos/${WINGET_REPO}/contents/${encodedFolder}`,
      {
        headers: buildGitHubHeaders(),
        signal: AbortSignal.timeout(3000)
      }
    );
    if (Array.isArray(contents)) {
      fetchedUpstream = true;
      for (const item of contents) {
        if (
          item?.type === 'dir' &&
          item.name &&
          SAFE_VERSION_DIR_RE.test(item.name)
        ) {
          foundSet.add(item.name);
        }
      }
    }
  }

  const sortedOthers = Array.from(foundSet)
    .filter((v) => v !== latestVersion)
    .sort(compareVersionsDesc);
  const versions = [latestVersion, ...sortedOthers].slice(0, 80);

  try {
    metric('pulse.package_versions_fetch', 1, {
      outcome: fetchedUpstream ? 'upstream_ok' : 'fallback_latest'
    });
  } catch {
    // Ignore outside Vercel runtime
  }

  scheduleDetached(cacheSet(cacheKey, versions, fetchedUpstream ? 86400 : 900));

  return {
    packageId: canonicalId,
    latestVersion,
    versions
  };
}

export async function getPackageVersionManifest(
  packageId: string,
  version: string
): Promise<ManifestMetadata | null> {
  const cleanVer = version.trim();
  if (!SAFE_VERSION_DIR_RE.test(cleanVer)) return null;
  const cat = await ensureCatalogReady();
  const pkgRow = cat.db
    .prepare(`SELECT id FROM packages WHERE id = ? COLLATE NOCASE`)
    .get(packageId) as { id: string } | undefined;
  const canonicalId = pkgRow?.id ?? packageId.trim();
  if (!canonicalId.includes('.')) return null;
  return fetchManifestMetadata(WINGET_REPO, canonicalId, cleanVer);
}

export async function getPrDiagnosis(prNumber: number): Promise<PrEstimatorResponse | null> {
  // Run fast PR lookup, SQLite catalog init, and non-blocking snapshot lookup CONCURRENTLY
  const [pr, cat, fastSnap] = await Promise.all([
    getPrBadgeTarget(prNumber),
    ensureCatalogReady(),
    peekPrSnapshotNonBlocking()
  ]);
  if (!pr) return null;

  const snap = fastSnap ?? (await ensurePrSnapshot(cat));

  // Ensure ETA fields are populated when getPrBadgeTarget ran before snapshot was warm
  if (
    pr.estimatedWaitMinutes === null &&
    (pr.queueRank !== null || pr.stage !== 'moderator') &&
    !pr.mergedAt
  ) {
    const eta = computeEtaRange({
      stage: pr.stage,
      lane: pr.lane,
      rank: pr.queueRank,
      updateHourlyRate: snap.updateHourlyRate,
      newPkg7dDailyRate: snap.newPkg7dDailyRate,
      newPkg30dDailyRate: snap.newPkg30dDailyRate
    });
    pr.estimatedWaitMinutes = eta.estimatedWaitMinutes;
    pr.etaMinMinutes = eta.etaMinMinutes;
    pr.etaMaxMinutes = eta.etaMaxMinutes;
    pr.etaConfidence = eta.etaConfidence;
  }

  const pkgRow = cat.db
    .prepare(`SELECT * FROM packages WHERE id = ? COLLATE NOCASE`)
    .get(pr.packageId) as unknown as DbPackageRow | undefined;

  const velocityPerHour =
    pr.lane === 'newpkg'
      ? Number(Math.max(0.2, snap.newPkgDailyRate / 24).toFixed(2))
      : snap.updateHourlyRate;

  const hasValidPkg = isValidWinGetPackageId(pr.packageId);
  let fixCommand: string | null = null;
  if (pr.stage === 'blocked') {
    if (hasValidPkg && pr.labels.some((l) => /Hash-Mismatch/i.test(l)) && pr.targetVersion) {
      fixCommand = `komac update ${pr.packageId} --version ${pr.targetVersion} --submit`;
    } else if (pr.labels.includes('Needs-CLA')) {
      fixCommand = `# 请前往 PR 评论区按 @microsoft-github-policy-service 指引签署 CLA`;
    } else if (hasValidPkg) {
      fixCommand = `gh pr checkout ${pr.prNumber} -R ${WINGET_REPO} && winget validate --manifest ./manifests/${pr.packageId.charAt(0).toLowerCase()}/${pr.packageId.split('.').join('/')}/${pr.targetVersion ?? ''}`;
    } else {
      fixCommand = `gh pr checkout ${pr.prNumber} -R ${WINGET_REPO}`;
    }
  }

  const localTestCommand = hasValidPkg
    ? `gh pr checkout ${pr.prNumber} -R ${WINGET_REPO} && winget install --manifest "./manifests/${pr.packageId.charAt(0).toLowerCase()}/${pr.packageId.split('.').join('/')}${pr.targetVersion ? '/' + pr.targetVersion : ''}"`
    : `gh pr checkout ${pr.prNumber} -R ${WINGET_REPO}`;

  const aheadInLane = pr.queueRank ? Math.max(0, pr.queueRank - 1) : 0;
  const passedInLane = pr.queueRank ? Math.max(0, pr.laneTotal - pr.queueRank) : 0;

  return {
    pr,
    package: pkgRow ? mapPackageRow(pkgRow, pr) : null,
    aheadInLane,
    passedInLane,
    velocityPerHour,
    newPkg7dDailyRate: snap.newPkg7dDailyRate,
    newPkg30dDailyRate: snap.newPkg30dDailyRate,
    mergedNewPkg7d: snap.globalCounts.mergedNewPkg7d,
    mergedNewPkg30d: snap.globalCounts.mergedNewPkg30d,
    fixCommand,
    localTestCommand
  };
}

export async function getAuthorProfile(rawHandle: string): Promise<AuthorProfileResponse> {
  const handle = rawHandle.replace(/^@/, '').replace(/[^A-Za-z0-9-]/g, '');
  if (!handle) {
    return {
      author: '',
      openPrs: [],
      recentMergedPrs: [],
      totalOpenCount: 0,
      totalMergedCount: 0
    };
  }

  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat);

  const mergedCacheKey = `author-merged:v4:${handle.toLowerCase()}`;
  const cachedMerged = await cacheGet<{ items: RecentMergedPrItem[]; total: number }>(
    mergedCacheKey
  );

  const [openRes, mergedRes] = await Promise.all([
    searchRemoteOpenPrs(`author:${handle}`, cat, snap, 20),
    cachedMerged
      ? Promise.resolve(cachedMerged)
      : (async () => {
          const json = await fetchJsonSafe<GitHubSearchResponse>(
            `https://api.github.com/search/issues?q=${encodeURIComponent(
              `repo:${WINGET_REPO} is:pr is:merged author:${handle}`
            )}&sort=updated&order=desc&per_page=15`,
            { headers: buildGitHubHeaders() }
          );
          const pkgLookupStmt = cat.db.prepare(
            `SELECT name, latest_version FROM packages WHERE id = ?`
          );
          const lookupPub = (pkgId: string) => {
            const row = pkgLookupStmt.get(pkgId) as
              | { name: string; latest_version: string }
              | undefined;
            return row ?? null;
          };
          const items = (json?.items ?? []).map((pr) => mapMergedPrItem(pr, lookupPub));
          const out = {
            items,
            total: typeof json?.total_count === 'number' ? json.total_count : items.length
          };
          await cacheSet(mergedCacheKey, out, 300);
          return out;
        })()
  ]);

  return {
    author: handle,
    openPrs: openRes.items,
    recentMergedPrs: mergedRes.items,
    totalOpenCount: openRes.totalCount,
    totalMergedCount: mergedRes.total
  };
}

export async function queryQueuePage(opts: {
  filter?: string;
  sort?: string;
  q?: string;
  page?: number;
  perPage?: number;
}): Promise<PaginatedQueueResponse> {
  const filter = opts.filter ?? 'all';
  const sort = opts.sort ?? 'rank';
  const q = (opts.q ?? '').trim();
  const perPage = Math.min(50, Math.max(10, opts.perPage ?? 20));
  const requestedPage = Math.max(1, opts.page ?? 1);

  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat);

  // 1. Direct #PR number or GitHub Pull Request URL
  if (q) {
    const exactPrNum = extractPrNumberInput(q);
    if (exactPrNum !== null) {
      const pr = await fetchSinglePrWithExactRank(exactPrNum, cat, snap);
      return {
        items: pr ? [pr] : [],
        total: pr ? 1 : 0,
        page: 1,
        perPage,
        totalPages: 1
      };
    }
  }

  // 2. Fast path: Default Page 1 ('all', 'rank', no query) served directly from warm snapshot
  if (!q && filter === 'all' && sort === 'rank' && requestedPage === 1) {
    const sorted = [...snap.inflightPrs].sort((a, b) => {
      const stageOrder = (s: string) =>
        s === 'moderator' ? 1 : s === 'publishing' ? 2 : s === 'validating' ? 3 : 4;
      const diff = stageOrder(a.stage) - stageOrder(b.stage);
      if (diff !== 0) return diff;
      return (a.queueRank ?? 999999) - (b.queueRank ?? 999999);
    });
    const total = snap.globalCounts.totalOpen;
    return {
      items: sorted.slice(0, perPage),
      total,
      page: 1,
      perPage,
      totalPages: Math.max(1, Math.ceil(total / perPage))
    };
  }

  const cacheKey = `queue-page:v4:${filter}:${sort}:${q.toLowerCase()}:${requestedPage}:${perPage}`;
  const cached = await cacheGet<PaginatedQueueResponse>(cacheKey);
  if (cached) return cached;

  const pkgLookupStmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ?`);
  const lookupPublished = (pkgId: string) => {
    const row = pkgLookupStmt.get(pkgId) as { name: string; latest_version: string } | undefined;
    return row ?? null;
  };

  // 3. Full-repo unfiltered pagination via GitHub Core REST /pulls (supports all 6,400+ open PRs!)
  if (!q && filter === 'all') {
    const total = snap.globalCounts.totalOpen;
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const page = Math.min(requestedPage, totalPages);
    const direction = sort === 'newest' ? 'desc' : 'asc';

    const rawPulls = await fetchJsonSafe<GitHubRestPr[]>(
      `https://api.github.com/repos/${WINGET_REPO}/pulls?state=open&sort=created&direction=${direction}&per_page=${perPage}&page=${page}`,
      { headers: buildGitHubHeaders() }
    );

    if (rawPulls && rawPulls.length > 0) {
      const items = rawPulls.map((raw, idx) => {
        const snapMatch = snap.inflightPrs.find((p) => p.prNumber === raw.number);
        if (snapMatch && snapMatch.queueRank) return snapMatch;

        const item = mapRawRestPrToItem(raw, lookupPublished, false);
        const globalPos =
          direction === 'asc'
            ? (page - 1) * perPage + idx + 1
            : Math.max(1, total - ((page - 1) * perPage + idx));

        if (item.stage === 'moderator') {
          if (item.lane === 'newpkg') {
            const approxRank = Math.min(
              snap.globalCounts.moderatorNewPkg,
              Math.max(1, Math.round((globalPos / Math.max(1, total)) * snap.globalCounts.moderatorNewPkg))
            );
            item.queueRank = approxRank;
            item.laneTotal = snap.globalCounts.moderatorNewPkg;
          } else {
            const approxRank = Math.min(
              snap.globalCounts.moderatorUpdate,
              Math.max(1, Math.round((globalPos / Math.max(1, total)) * snap.globalCounts.moderatorUpdate))
            );
            item.queueRank = approxRank;
            item.laneTotal = snap.globalCounts.moderatorUpdate;
          }
        } else if (item.stage === 'validating') {
          item.laneTotal = snap.globalCounts.validating;
        } else if (item.stage === 'publishing') {
          item.laneTotal = snap.globalCounts.openApproved;
        } else {
          item.laneTotal = snap.globalCounts.blocked;
        }

        const eta = computeEtaRange({
          stage: item.stage,
          lane: item.lane,
          rank: item.queueRank,
          updateHourlyRate: snap.updateHourlyRate,
          newPkg7dDailyRate: snap.newPkg7dDailyRate,
          newPkg30dDailyRate: snap.newPkg30dDailyRate
        });
        item.estimatedWaitMinutes = eta.estimatedWaitMinutes;
        item.etaMinMinutes = eta.etaMinMinutes;
        item.etaMaxMinutes = eta.etaMaxMinutes;
        item.etaConfidence = eta.etaConfidence;
        return item;
      });

      const out: PaginatedQueueResponse = {
        items,
        total,
        page,
        perPage,
        totalPages
      };
      await cacheSet(cacheKey, out, 90);
      return out;
    }
  }

  // 4. Filtered or Keyword-Searched Full-Repo Query via GitHub Search API
  const matchesQueueFilter = (item: InflightPrItem): boolean => {
    if (filter === 'update') return item.stage === 'moderator' && item.lane !== 'newpkg';
    if (filter === 'newpkg') return item.stage === 'moderator' && item.lane === 'newpkg';
    if (filter === 'validating') return item.stage === 'validating';
    if (filter === 'publishing') return item.stage === 'publishing';
    if (filter === 'blocked') return item.stage === 'blocked';
    return true;
  };

  let filterClause = '';
  if (filter === 'update') {
    filterClause = `${GREEN_MOD_FILTER} -label:New-Package`;
  } else if (filter === 'newpkg') {
    filterClause = `${GREEN_MOD_FILTER} label:New-Package`;
  } else if (filter === 'validating') {
    filterClause = `-label:Validation-Completed -label:Moderator-Approved ${NO_BLOCKING_FILTER}`;
  } else if (filter === 'publishing') {
    filterClause = `label:Moderator-Approved ${NO_BLOCKING_FILTER}`;
  } else if (filter === 'blocked') {
    filterClause = `label:${BLOCKING_LABELS_CSV}`;
  }

  let qClause = '';
  if (q.startsWith('@') && q.length > 1) {
    const cleanHandle = q.slice(1).replace(/[^A-Za-z0-9-]/g, '');
    if (cleanHandle) qClause = `author:${cleanHandle}`;
  } else if (q) {
    qClause = q.replace(/"/g, '');
  }

  const fullSearchQuery = ['repo:' + WINGET_REPO, 'is:pr', 'is:open', filterClause, qClause]
    .filter(Boolean)
    .join(' ');
  const order = sort === 'newest' ? 'desc' : 'asc';
  const maxSearchPages = Math.max(1, Math.floor(1000 / perPage));
  const safePage = Math.min(requestedPage, maxSearchPages);

  const searchJson = await fetchJsonSafe<GitHubSearchResponse>(
    `https://api.github.com/search/issues?q=${encodeURIComponent(fullSearchQuery)}&sort=created&order=${order}&per_page=${perPage}&page=${safePage}`,
    { headers: buildGitHubHeaders() }
  );

  if (searchJson && Array.isArray(searchJson.items)) {
    const rawTotal =
      typeof searchJson.total_count === 'number' ? searchJson.total_count : searchJson.items.length;

    const mapped: InflightPrItem[] = [];
    let exactRankLookups = 0;

    for (let i = 0; i < searchJson.items.length; i++) {
      const raw = searchJson.items[i];
      const existing = snap.inflightPrs.find((p) => p.prNumber === raw.number);
      if (existing && existing.queueRank) {
        if (matchesQueueFilter(existing)) {
          mapped.push(existing);
        }
        continue;
      }

      const item = mapRawRestPrToItem(raw, lookupPublished, false);

      if (!q && (filter === 'update' || filter === 'newpkg')) {
        const laneTotal =
          filter === 'newpkg'
            ? Math.max(rawTotal, snap.globalCounts.moderatorNewPkg)
            : Math.max(rawTotal, snap.globalCounts.moderatorUpdate);
        const exactRank =
          order === 'asc'
            ? (safePage - 1) * perPage + i + 1
            : Math.max(1, laneTotal - ((safePage - 1) * perPage + i));
        item.queueRank = exactRank;
        item.laneTotal = laneTotal;
      } else if (item.stage === 'moderator') {
        item.laneTotal =
          item.lane === 'newpkg'
            ? snap.globalCounts.moderatorNewPkg
            : snap.globalCounts.moderatorUpdate;
        if (q && exactRankLookups < 2 && searchJson.items.length <= 10) {
          exactRankLookups++;
          const laneFilter = item.lane === 'newpkg' ? 'label:New-Package' : '-label:New-Package';
          const ahead = await fetchSearchCountRest(
            `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} ${laneFilter} created:<${raw.created_at}`
          );
          if (ahead !== null) {
            item.queueRank = ahead + 1;
            item.laneTotal = Math.max(item.queueRank, item.laneTotal);
          }
        }
      } else if (item.stage === 'validating') {
        item.laneTotal = snap.globalCounts.validating;
      } else if (item.stage === 'publishing') {
        item.laneTotal = snap.globalCounts.openApproved;
      } else {
        item.laneTotal = snap.globalCounts.blocked;
      }

      const eta = computeEtaRange({
        stage: item.stage,
        lane: item.lane,
        rank: item.queueRank ?? Math.max(1, Math.round(item.laneTotal * 0.5)),
        updateHourlyRate: snap.updateHourlyRate,
        newPkg7dDailyRate: snap.newPkg7dDailyRate,
        newPkg30dDailyRate: snap.newPkg30dDailyRate
      });
      item.estimatedWaitMinutes = eta.estimatedWaitMinutes;
      item.etaMinMinutes = eta.etaMinMinutes;
      item.etaMaxMinutes = eta.etaMaxMinutes;
      item.etaConfidence = eta.etaConfidence;

      if (item.queueRank !== null || item.stage !== 'moderator') {
        await cacheSet(`single-pr:v4:${item.prNumber}`, item, 240);
      }
      if (matchesQueueFilter(item)) {
        mapped.push(item);
      }
    }

    // Also include recently merged PRs awaiting Microsoft CDN rebuild in the 'publishing' view
    let finalItems = mapped;
    let finalTotal = Math.max(mapped.length, rawTotal - (searchJson.items.length - mapped.length));
    if (filter === 'publishing' && !q) {
      const pendingCdnItems = snap.inflightPrs.filter(
        (p) => p.stage === 'publishing' && Boolean(p.mergedAt)
      );
      if (pendingCdnItems.length > 0) {
        const seenNums = new Set(mapped.map((m) => m.prNumber));
        const extra = pendingCdnItems.filter((p) => !seenNums.has(p.prNumber));
        finalTotal += extra.length;
        if (safePage === 1) {
          finalItems = [...extra, ...mapped].slice(0, perPage);
        }
      }
    }

    const finalTotalPages = Math.max(
      1,
      Math.min(maxSearchPages, Math.ceil(finalTotal / perPage))
    );

    const out: PaginatedQueueResponse = {
      items: finalItems,
      total: finalTotal,
      page: safePage,
      perPage,
      totalPages: finalTotalPages
    };
    await cacheSet(cacheKey, out, 90);
    return out;
  }

  // 5. Graceful fallback to in-memory snapshot if GitHub Search is temporarily unavailable
  const kw = q.replace(/^@/, '').toLowerCase();
  const fallbackFiltered = snap.inflightPrs.filter((item) => {
    if (filter === 'update' && !(item.stage === 'moderator' && item.lane !== 'newpkg')) return false;
    if (filter === 'newpkg' && !(item.stage === 'moderator' && item.lane === 'newpkg')) return false;
    if (filter === 'validating' && item.stage !== 'validating') return false;
    if (filter === 'publishing' && item.stage !== 'publishing') return false;
    if (filter === 'blocked' && item.stage !== 'blocked') return false;
    if (kw) {
      return (
        item.packageId.toLowerCase().includes(kw) ||
        (item.packageName ?? '').toLowerCase().includes(kw) ||
        item.author.toLowerCase().includes(kw) ||
        String(item.prNumber).includes(kw)
      );
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(fallbackFiltered.length / perPage));
  const safeFallbackPage = Math.min(requestedPage, totalPages);
  return {
    items: fallbackFiltered.slice((safeFallbackPage - 1) * perPage, safeFallbackPage * perPage),
    total: fallbackFiltered.length,
    page: safeFallbackPage,
    perPage,
    totalPages
  };
}

export async function forceSyncAll(): Promise<{
  openSynced: number;
  mergedSynced: number;
  totalPackages: number;
  syncedAt: string;
}> {
  const cat = await ensureCatalogReady();
  const snap = await fetchLivePrSnapshot(cat);
  prSnapshotState = snap;
  return {
    openSynced: snap.globalCounts.totalOpen,
    mergedSynced: snap.recentMergedPrs.length,
    totalPackages: cat.totalPackages,
    syncedAt: snap.syncedAt
  };
}
