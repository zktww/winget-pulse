import { buildSitemapSnapshot, LEGACY_BUCKETS } from './sitemap.js';
import { inNewPackageReview, newPackageEta, type EtaArchive } from '../shared/newPackageEta.js';
import { getEtaArchive } from './queue/eta-archive.js';
import { guidesForPackage } from '../shared/guides.js';
import { updateSample } from './updates.js';
import {
  BLOCKING_LABELS_CSV, GREEN_MOD_FILTER, NO_BLOCKING_FILTER, WINGET_REPO,
  computeEtaRange, fetchLivePrSnapshot, friendlyNameFromId, mapMergedPrItem, mapRawRestPrToItem,
  type GitHubRestPr, type GitHubSearchResponse, type PrSnapshot
} from './queue/snapshot.js';
import { CATALOG_PAGE_SIZE } from '../shared/catalog.js';
import { relatedBranchIds } from './catalog/branches.js';
import { publicationOf } from '../shared/publication.js';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { cacheGet, cacheSet } from './cache.js';
import { buildGitHubHeaders, fetchJsonSafe, fetchSearchCountRest, githubFetch, githubTimeout, UpstreamUnavailable } from './github/client.js';
import { metric, waitUntil } from '@vercel/functions';
import { searchCatalogRows, type DbPackageRow } from './catalog/search.js';
import { readCatalogRows } from './catalog/pages.js';
import { buildCatalogDbFromMsixBytes } from './catalog/builder.js';
export { buildCatalogDbFromMsixBytes } from './catalog/builder.js';
import type {
  AuthorProfileResponse,
  InflightPrItem,
  ManifestMetadata,
  OverviewResponse,
  PackageDetailResponse,
  PackageSummary,
  PackageVersionsResponse,
  PaginatedQueueResponse,
  PrEstimatorResponse,
  RecentMergedPrItem,
  UnifiedSearchResponse,
  UpdatesResponse
} from '../shared/types';
import {
  isValidWinGetPackageId,
  parsePrTitleAndPaths
} from './classifier.js';
import { fetchManifestMetadata } from './manifest-fetcher.js';

const CDN_MSIX_URL =
  process.env.WINGET_CDN_MSIX_URL || 'https://cdn.winget.microsoft.com/cache/source2.msix';

const CATALOG_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const CATALOG_FORCE_REFRESH_COOLDOWN_MS = 15 * 1000;
const PR_STALE_INTERVAL_MS = 5 * 60 * 1000;
const SNAPSHOT_GRACE_MS = 900;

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

let catalogState: CatalogState | null = null;
let catalogInitPromise: Promise<CatalogState> | null = null;
let catalogRefreshPromise: Promise<void> | null = null;
let lastForceOriginCheckAtMs = 0;

let prSnapshotState: PrSnapshot | null = null;
let prRefreshPromise: Promise<PrSnapshot> | null = null;

export function resolveBundledDataDir(): string {
  if (process.env.PULSE_DATA_DIR) return path.resolve(process.env.PULSE_DATA_DIR);
  if (process.env.VITEST && process.env.PULSE_FIXTURE === '1') return path.resolve('tmp/test-data');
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
  // All SQLite reads are synchronous DatabaseSync calls, so a short grace window
  // safely clears any current tick while reclaiming ~65 MiB native memory promptly.
  const timer = setTimeout(() => {
    if (catalogState === prev) return;
    try {
      if (prev.rawDb.isOpen) {
        prev.rawDb.close();
      }
    } catch {
      // Ignore close error
    }
  }, 5_000);
  timer.unref?.();
}

function buildCdnMsixUrl(bypassPopCache = false): string {
  if (!bypassPopCache) return CDN_MSIX_URL;
  const sep = CDN_MSIX_URL.includes('?') ? '&' : '?';
  return `${CDN_MSIX_URL}${sep}nocache=${Math.floor(Date.now() / 60_000)}`;
}

async function fetchLiveCatalogState(bypassPopCache = false): Promise<CatalogState> {
  const startedAt = performance.now();
  try {
    const res = await fetch(buildCdnMsixUrl(bypassPopCache), {
      signal: AbortSignal.timeout(20_000),
      headers: {
        'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache'
      }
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

function startCatalogRefresh(bypassPopCache = false): Promise<void> {
  if (catalogRefreshPromise) return catalogRefreshPromise;
  const checkPromise = (async () => {
    try {
      const head = await fetch(buildCdnMsixUrl(bypassPopCache), {
        method: 'HEAD',
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent': 'WinGet-Pulse/2.0',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache'
        }
      });
      if (!head.ok) throw new Error(`CDN HEAD ${head.status}`);
      const latestEtag = (head.headers.get('etag') ?? '').replace(/"/g, '');
      if (catalogState && latestEtag && latestEtag === catalogState.etag) {
        catalogState.lastCheckedAtMs = Date.now();
        const remoteLastMod = head.headers.get('last-modified');
        if (remoteLastMod && Number.isFinite(Date.parse(remoteLastMod))) {
          catalogState.lastModified = remoteLastMod;
        }
        metric('pulse.catalog_sync', 1, { outcome: 'not_modified' });
        return;
      }
      const fresh = await fetchLiveCatalogState(bypassPopCache);
      const prev = catalogState;
      catalogState = fresh;
      const freshMs = Date.parse(fresh.lastModified) || 0;
      if (sharedSitemapMemo && sharedSitemapMemo.lastModifiedMs <= freshMs) {
        sharedSitemapMemo = null;
      }
      syncSharedSitemapCache(fresh);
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
      catalogRefreshPromise = null;
    }
  })();
  catalogRefreshPromise = checkPromise;
  scheduleDetached(checkPromise);
  return checkPromise;
}

export function isCatalogRefreshPending(): boolean {
  if (catalogRefreshPromise) return true;
  if (!catalogState || catalogState.sourceVersion === 'fixture') return false;
  return Date.now() - catalogState.lastCheckedAtMs > CATALOG_CHECK_INTERVAL_MS;
}

async function ensureCatalogReady(): Promise<CatalogState> {
  if (catalogState) {
    if (Date.now() - catalogState.lastCheckedAtMs > CATALOG_CHECK_INTERVAL_MS) {
      startCatalogRefresh();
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
      const bundledAgeMs = Date.now() - (Date.parse(meta.lastModified) || 0);
      const needsImmediateCheck =
        meta.sourceVersion !== 'fixture' &&
        !process.env.VITEST &&
        bundledAgeMs > CATALOG_CHECK_INTERVAL_MS;
      catalogState = createCatalogState({
        db,
        etag: meta.etag,
        lastModified: meta.lastModified,
        sourceVersion: meta.sourceVersion,
        totalPackages: cntRow?.cnt ?? meta.totalPackages,
        lastCheckedAtMs:
          meta.sourceVersion === 'fixture'
            ? Date.now()
            : needsImmediateCheck
              ? 0
              : Date.now() - CATALOG_CHECK_INTERVAL_MS + 10_000
      });
      if (needsImmediateCheck) {
        startCatalogRefresh();
      }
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

const SNAPSHOT_KEY = `pr-snapshot:v11:${WINGET_REPO}`;
const BACKUP_KEY = SNAPSHOT_KEY + ':backup';
let retryAfter = 0;

function refreshSnapshot(cat: CatalogState): Promise<PrSnapshot> {
  if (!prRefreshPromise) {
    prRefreshPromise = fetchLivePrSnapshot(cat, !!prSnapshotState?.complete)
      .then(async fresh => {
        await cacheSet(SNAPSHOT_KEY, fresh, 300);
        if (fresh.complete) await cacheSet(BACKUP_KEY, fresh, 7 * 86400);
        retryAfter = 0;
        prSnapshotState = fresh;
        return fresh;
      })
      .catch(error => {
        retryAfter = Date.now() + 60_000;
        throw error;
      })
      .finally(() => { prRefreshPromise = null; });
  }
  return prRefreshPromise;
}

async function peekPrSnapshotNonBlocking(cat?: CatalogState): Promise<PrSnapshot | null> {
  const now = Date.now();
  if (!prSnapshotState) {
    const cached = (await cacheGet<PrSnapshot>(SNAPSHOT_KEY)) ?? (await cacheGet<PrSnapshot>(BACKUP_KEY));
    if (cached && !prSnapshotState) prSnapshotState = cached;
  }
  if (prSnapshotState && now - prSnapshotState.fetchedAtMs > 7 * 86400_000) prSnapshotState = null;
  if ((!prSnapshotState || now - prSnapshotState.fetchedAtMs >= PR_STALE_INTERVAL_MS) && now >= retryAfter) {
    const refresh = refreshSnapshot(cat ?? await ensureCatalogReady());
    // Background work never replaces the shared rejection with a null snapshot.
    scheduleDetached(refresh.catch(() => undefined));
  }
  return prSnapshotState;
}

async function ensurePrSnapshot(cat: CatalogState, graceMs = 0): Promise<PrSnapshot> {
  const snap = await peekPrSnapshotNonBlocking(cat);
  // Overview and feed readers can briefly join a refresh already in progress.
  // A slow or failed refresh must not discard the previous sample or change its timestamp.
  if (snap && graceMs && prRefreshPromise && Date.now() - snap.fetchedAtMs >= PR_STALE_INTERVAL_MS) {
    const refresh = prRefreshPromise;
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(snap), graceMs);
      refresh.then(fresh => {
        clearTimeout(timer);
        resolve(fresh);
      }, () => {
        clearTimeout(timer);
        resolve(snap);
      });
    });
  }
  if (snap) return snap;
  if (prRefreshPromise) return prRefreshPromise;
  if (prSnapshotState) return prSnapshotState;
  throw new UpstreamUnavailable();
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

type RemotePrSearch = { items: InflightPrItem[]; totalCount: number };
const pendingSearches = new Map<string, Promise<RemotePrSearch>>();

async function searchRemoteOpenPrs(
  searchClause: string,
  cat: CatalogState,
  snap: PrSnapshot,
  limit = 10
): Promise<RemotePrSearch> {
  // Searches share GitHub's quota. Scope cached ranks to their original snapshot,
  // and avoid placing user-entered text in runtime cache keys.
  const digest = createHash('sha256')
    .update(JSON.stringify([WINGET_REPO, cat.etag, snap.syncedAt, searchClause.toLowerCase(), limit]))
    .digest('hex');
  const cacheKey = 'pr-search:v6:' + digest;
  const pending = pendingSearches.get(cacheKey);
  if (pending) return pending;
  const task = readRemoteOpenPrs(cacheKey, searchClause, cat, snap, limit);
  pendingSearches.set(cacheKey, task);
  try {
    return await task;
  } finally {
    pendingSearches.delete(cacheKey);
  }
}

async function readRemoteOpenPrs(
  cacheKey: string, searchClause: string, cat: CatalogState, snap: PrSnapshot, limit: number
): Promise<RemotePrSearch> {
  const cached = await cacheGet<RemotePrSearch>(cacheKey);
  if (cached) return cached;

  const fullQ = `repo:${WINGET_REPO} is:pr is:open ${searchClause}`;
  const res = await githubFetch(
    `https://api.github.com/search/issues?q=${encodeURIComponent(fullQ)}&per_page=${Math.min(20, limit)}`,
    {
      headers: buildGitHubHeaders(),
      signal: AbortSignal.timeout(githubTimeout(2200))
    },
    { slimPulls: true }
  ).catch(() => null);
  if (!res?.ok) throw new UpstreamUnavailable();

  const json = (await res.json()) as GitHubSearchResponse;
  if (!Array.isArray(json.items) || json.incomplete_results) throw new UpstreamUnavailable();
  const rawItems = json.items;
  const totalCount = typeof json.total_count === 'number' ? json.total_count : rawItems.length;

  const pkgLookupStmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ? COLLATE NOCASE`);
  const lookupPublished = (pkgId: string) => {
    const row = pkgLookupStmt.get(pkgId) as { name: string; latest_version: string } | undefined;
    return row ?? null;
  };

  const mapped: InflightPrItem[] = [];
  let rankLookups = 0;
  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    if (raw.state && raw.state !== 'open') continue;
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
          item.rankSource = 'exact';
          item.laneTotal = Math.max(item.queueRank, item.laneTotal);
        }
      }
    }

    const eta = computeEtaRange({
      stage: item.stage,
      lane: item.lane,
      rank: item.queueRank,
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
    const pkgKey = `pkg-prs:v6:${item.packageId.toLowerCase()}`;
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

function estimateLaneRankFromAnchors(
  item: InflightPrItem,
  snap: PrSnapshot | null,
  laneTotal: number
): number | null {
  if (!snap || laneTotal <= 0) return null;
  const targetMs = Date.parse(item.createdAt);
  if (!Number.isFinite(targetMs)) return null;
  const isNewPkg = item.lane === 'newpkg';
  const anchors = snap.inflightPrs
    .filter(
      (p) =>
        !p.mergedAt &&
        p.stage === 'moderator' &&
        (isNewPkg ? p.lane === 'newpkg' : p.lane !== 'newpkg') &&
        typeof p.queueRank === 'number' &&
        p.queueRank >= 1 &&
        Number.isFinite(Date.parse(p.createdAt))
    )
    .map((p) => ({ ms: Date.parse(p.createdAt), rank: p.queueRank! }))
    .sort((a, b) => a.ms - b.ms || a.rank - b.rank);
  if (anchors.length === 0) return null;
  if (targetMs <= anchors[0].ms) return 1;
  const last = anchors[anchors.length - 1];
  if (targetMs >= last.ms) return Math.min(laneTotal, Math.max(1, last.rank));
  for (let i = 1; i < anchors.length; i++) {
    const prev = anchors[i - 1];
    const curr = anchors[i];
    if (targetMs <= curr.ms) {
      const spanMs = Math.max(1, curr.ms - prev.ms);
      const ratio = (targetMs - prev.ms) / spanMs;
      const interp = Math.round(prev.rank + ratio * (curr.rank - prev.rank));
      return Math.min(laneTotal, Math.max(1, interp));
    }
  }
  return null;
}

/**
 * Ultra-fast dedicated lookup for `/badge/pr/:num.svg` designed to stay well under
 * GitHub Camo's strict 4.0-second upstream timeout even on cold starts.
 * Never blocks on full 39-alias GraphQL snapshot syncs or unnecessary SQLite loads.
 */
export async function getPrBadgeTarget(
  prNumber: number,
  opts?: { fastBudget?: boolean }
): Promise<InflightPrItem | null> {
  const freshKey = `single-pr:v7:${WINGET_REPO}:${prNumber}`;
  const backupKey = `single-pr:backup:v7:${WINGET_REPO}:${prNumber}`;

  const cached = await cacheGet<InflightPrItem>(freshKey);
  if (cached && !cached.mergedAt) return cached;
  if (cached?.mergedAt) {
    const current = await getPackageSummaryFast(cached.packageId);
    if ((current?.latestVersion ?? null) === cached.publishedVersion &&
        publicationOf(cached) === cached.publication) return cached;
  }

  const pullTimeoutMs = opts?.fastBudget ? 1800 : githubTimeout(1800);
  const auxTimeoutMs = opts?.fastBudget ? 1200 : githubTimeout(1400);

  const [prRes, snap, backupPr] = await Promise.all([
    githubFetch(
      `https://api.github.com/repos/${WINGET_REPO}/pulls/${prNumber}`,
      {
        headers: buildGitHubHeaders(),
        signal: AbortSignal.timeout(pullTimeoutMs)
      },
      { slimPulls: true }
    ).catch(() => null),
    peekPrSnapshotNonBlocking(),
    cacheGet<InflightPrItem>(backupKey)
  ]);

  const backup = () => {
    const prior = backupPr ?? snap?.inflightPrs.find(item => item.prNumber === prNumber);
    if (prior) return { ...prior, stale: true };
    throw new UpstreamUnavailable();
  };
  if (!prRes) return backup();
  if (prRes.status === 404) return null;
  if (!prRes.ok) return backup();

  const raw = (await prRes.json().catch(() => null)) as (GitHubRestPr & { merged?: boolean }) | null;
  if (!raw?.title || raw.number !== prNumber) return backup();

  const isMerged = Boolean(raw.merged || raw.merged_at);
  let lookupPublished: (pkgId: string) => { name: string; latest_version: string } | null =
    () => null;

  if (isMerged || catalogState) {
    const cat = catalogState ?? (await ensureCatalogReady().catch(() => null));
    if (cat) {
      const stmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ? COLLATE NOCASE`);
      lookupPublished = (pkgId: string) => {
        const row = stmt.get(pkgId) as { name: string; latest_version: string } | undefined;
        return row ?? null;
      };
    }
  }

  if (raw.state === 'closed' && !isMerged) {
    const closedItem = mapRawRestPrToItem(raw, lookupPublished, false);
    await enrichPrItemFromFilesIfUnknown(closedItem, lookupPublished, auxTimeoutMs);
    closedItem.stage = 'blocked';
    closedItem.publication = 'closed';
    closedItem.blockingReason = '该 PR 已关闭且未合并 (Closed without merge)';
    closedItem.etaConfidence = 'low';
    scheduleDetached(
      Promise.all([cacheSet(freshKey, closedItem, 300), cacheSet(backupKey, closedItem, 7 * 86400)])
    );
    return closedItem;
  }

  const item = mapRawRestPrToItem(raw, lookupPublished, isMerged);
  await enrichPrItemFromFilesIfUnknown(item, lookupPublished, auxTimeoutMs);
  if (isMerged) {
    item.publication = publicationOf(item);
    item.labels = ['Merged'];
    if (item.publication === 'published') item.labels.push('CDN-Synced');
    if (item.publication === 'pending') item.labels.push('Pending-CDN-Refresh');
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

    if (snap && snapshotStatus(snap) !== 'stale' && snapMatch && snapMatch.lane === item.lane && snapMatch.rankSource === 'exact' && snapMatch.queueRank !== null) {
      item.queueRank = snapMatch.queueRank;
      item.rankSource = snapMatch.rankSource ?? 'estimated';
      item.laneTotal = Math.max(snapMatch.queueRank, snapLaneTotal || snapMatch.laneTotal);
    } else {
      const laneFilter = item.lane === 'newpkg' ? 'label:New-Package' : '-label:New-Package';
      const [aheadCount, liveLaneTotal] = await Promise.all([
        fetchSearchCountRest(
          `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} ${laneFilter} created:<${raw.created_at}`,
          auxTimeoutMs
        ),
        snapLaneTotal > 0
          ? Promise.resolve(snapLaneTotal)
          : fetchSearchCountRest(
              `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} ${laneFilter}`,
              auxTimeoutMs
            )
      ]);

      const resolvedLaneTotal = liveLaneTotal ?? (snapLaneTotal || backupPr?.laneTotal || 0);

      if (aheadCount !== null) {
        item.queueRank = aheadCount + 1;
        item.rankSource = 'exact';
        item.laneTotal = Math.max(item.queueRank, resolvedLaneTotal || item.queueRank);
      } else if (snapMatch?.lane === item.lane && snapMatch.queueRank) {
        item.queueRank = snapMatch.queueRank;
        item.laneTotal = Math.max(snapMatch.queueRank, snapLaneTotal || snapMatch.laneTotal);
        item.rankSource = 'estimated';
      } else if (backupPr && backupPr.lane === item.lane && backupPr.stage === 'moderator' && backupPr.queueRank !== null) {
        item.queueRank = backupPr.queueRank;
        item.rankSource = 'estimated';
        item.laneTotal = Math.max(backupPr.queueRank, resolvedLaneTotal || item.queueRank);
      } else {
        const estimated = estimateLaneRankFromAnchors(item, snap, resolvedLaneTotal);
        if (estimated !== null) {
          item.queueRank = estimated;
          item.rankSource = 'estimated';
          item.laneTotal = Math.max(estimated, resolvedLaneTotal);
        } else {
          item.queueRank = null;
          item.laneTotal = resolvedLaneTotal;
        }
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

async function linkedPullRequest(packageId: string, pr: number): Promise<InflightPrItem | undefined> {
  const item = await getPrBadgeTarget(pr);
  return item?.packageId.toLowerCase() === packageId.toLowerCase() ? item : undefined;
}

function mergedItemToInflight(
  m: RecentMergedPrItem,
  publishedVersion: string | null = null
): InflightPrItem {
  return {
    prNumber: m.prNumber,
    title: m.title,
    packageId: m.packageId,
    packageName: m.packageName || null,
    publishedVersion,
    targetVersion: m.targetVersion,
    author: m.author,
    stage: 'publishing',
    lane: m.lane,
    queueRank: null,
    checkedAt: new Date().toISOString(),
    publication: publicationOf({
      lane: m.lane,
      mergedAt: m.mergedAt,
      targetVersion: m.targetVersion,
      publishedVersion
    }),
    rankSource: 'unknown',
    laneTotal: 0,
    estimatedWaitMinutes: null,
    etaMinMinutes: null,
    etaMaxMinutes: null,
    etaConfidence: 'medium',
    labels: m.lane === 'newpkg' ? ['New-Package', 'Merged'] : ['Merged'],
    blockingReason: null,
    createdAt: m.mergedAt,
    updatedAt: m.mergedAt,
    mergedAt: m.mergedAt,
    htmlUrl: m.htmlUrl
  };
}

function dedupeMergedItems(items: RecentMergedPrItem[]): RecentMergedPrItem[] {
  const seen = new Set<number>();
  const out: RecentMergedPrItem[] = [];
  for (const item of items) {
    if (!seen.has(item.prNumber)) {
      seen.add(item.prNumber);
      out.push(item);
    }
  }
  return out;
}

export interface PendingPackageIconHint {
  id: string;
  publisher: string;
  targetVersion: string | null;
  author: string | null;
  merged: boolean;
}

export async function getPendingPackageIconHint(
  packageId: string
): Promise<PendingPackageIconHint | null> {
  if (!isValidWinGetPackageId(packageId)) return null;
  const lowerId = packageId.toLowerCase();
  const cat = await ensureCatalogReady();
  const snap = await peekPrSnapshotNonBlocking(cat);
  if (snap) {
    const mergedHit = [...snap.recentMergedPrs, ...snap.newlyAddedPrs].find(
      (m) => m.packageId.toLowerCase() === lowerId
    );
    if (mergedHit) {
      return {
        id: mergedHit.packageId,
        publisher: mergedHit.publisher || mergedHit.packageId.split('.')[0] || 'Community',
        targetVersion: mergedHit.targetVersion,
        author: mergedHit.author,
        merged: true
      };
    }
    const openHit = snap.inflightPrs.find((p) => p.packageId.toLowerCase() === lowerId);
    if (openHit) {
      return {
        id: openHit.packageId,
        publisher: openHit.packageId.split('.')[0] || 'Community',
        targetVersion: openHit.targetVersion,
        author: openHit.author,
        merged: Boolean(openHit.mergedAt || openHit.stage === 'publishing')
      };
    }
  }
  const cachedMerged = await cacheGet<RecentMergedPrItem[]>(`pkg-merged:v5:${lowerId}`);
  if (cachedMerged?.[0]) {
    const m = cachedMerged[0];
    return {
      id: m.packageId,
      publisher: m.publisher || m.packageId.split('.')[0] || 'Community',
      targetVersion: m.targetVersion,
      author: m.author,
      merged: true
    };
  }
  const cachedOpen = await cacheGet<InflightPrItem[]>(`pkg-prs:v6:${lowerId}`);
  if (cachedOpen?.[0]) {
    const p = cachedOpen[0];
    return {
      id: p.packageId,
      publisher: p.packageId.split('.')[0] || 'Community',
      targetVersion: p.targetVersion,
      author: p.author,
      merged: Boolean(p.mergedAt || p.stage === 'publishing')
    };
  }
  return null;
}

export async function getPackageBadgeTarget(
  packageId: string,
  pr?: number,
  budgetMs = 2200
): Promise<{
  pkg: PackageSummary | null;
  inflightPr: InflightPrItem | null;
}> {
  if (!isValidWinGetPackageId(packageId)) {
    return { pkg: null, inflightPr: null };
  }
  const deadlineAt = performance.now() + budgetMs;
  const remainingMs = () => Math.round(deadlineAt - performance.now());

  const fastPkg = await getPackageSummaryFast(packageId);
  if (pr) {
    const linked = await linkedPullRequest(packageId, pr).catch(error => {
      if (!fastPkg) throw error;
      return undefined;
    });
    if (linked || fastPkg) return { pkg: fastPkg, inflightPr: linked ?? null };
  }
  if (fastPkg?.latestVersion) {
    return { pkg: fastPkg, inflightPr: fastPkg.inflight ?? null };
  }

  const lowerId = packageId.toLowerCase();
  const freshBadgeKey = `pkg-badge-pr:v2:${lowerId}`;
  const backupBadgeKey = `pkg-badge-pr:backup:v2:${lowerId}`;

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
  if (found.length === 0 && snap) {
    const snapMergedHit = [...snap.recentMergedPrs, ...snap.newlyAddedPrs].find(
      (m) => m.packageId.toLowerCase() === lowerId
    );
    if (snapMergedHit) {
      found = [mergedItemToInflight(snapMergedHit, null)];
    }
  }
  if (found.length === 0 && packageId.includes('.')) {
    const badgeSearchKey = `pkg-badge-search:v1:${lowerId}`;
    const cached = await cacheGet<InflightPrItem[]>(badgeSearchKey);
    if (cached) {
      found = cached;
    } else {
      const searchTimeout = Math.max(400, Math.min(1300, remainingMs() - 200));
      const searchQ = `repo:${WINGET_REPO} is:pr "${packageId}" in:title`;
      const searchRes = await fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(searchQ)}&sort=updated&order=desc&per_page=5`,
        {
          headers: buildGitHubHeaders(),
          signal: AbortSignal.timeout(searchTimeout)
        },
        { slimPulls: true }
      );
      if (!Array.isArray(searchRes?.items) || searchRes.incomplete_results) {
        if (backupBadgePr?.pr) return { pkg: fastPkg, inflightPr: { ...backupBadgePr.pr, stale: true } };
        throw new UpstreamUnavailable();
      }
      const rawItems = searchRes?.items ?? [];
      const openMatches = rawItems
        .filter((raw) => raw.state === 'open')
        .map((raw) => mapRawRestPrToItem(raw, () => null, false))
        .filter((p) => p.packageId.toLowerCase() === lowerId);
      const mergedMatches =
        openMatches.length > 0
          ? []
          : rawItems
              .filter((raw) => Boolean(raw.merged_at || raw.pull_request?.merged_at))
              .map((raw) => mapRawRestPrToItem(raw, () => null, true))
              .filter((p) => p.packageId.toLowerCase() === lowerId);
      found = openMatches.length > 0 ? openMatches : mergedMatches;
      scheduleDetached(cacheSet(badgeSearchKey, found, 240));
    }
  }

  let primaryPr = found[0] ?? null;
  if (primaryPr && primaryPr.stage === 'moderator' && primaryPr.queueRank === null) {
    const backupRanked =
      backupBadgePr?.pr &&
      backupBadgePr.pr.prNumber === primaryPr.prNumber &&
      backupBadgePr.pr.queueRank !== null
        ? { ...backupBadgePr.pr, stale: true }
        : { ...primaryPr, stale: true };
    const rankBudget = remainingMs() - 100;
    if (rankBudget >= 350) {
      const exact = await new Promise<InflightPrItem | null>((resolve) => {
        const timer = setTimeout(() => resolve(backupRanked), rankBudget);
        getPrBadgeTarget(primaryPr!.prNumber).then(
          (val) => {
            clearTimeout(timer);
            resolve(val ?? backupRanked);
          },
          () => {
            clearTimeout(timer);
            resolve(backupRanked);
          }
        );
      });
      if (exact) primaryPr = exact;
    } else {
      primaryPr = backupRanked;
    }
  }

  if (!primaryPr?.stale) {
    scheduleDetached(
      Promise.all([
        cacheSet(freshBadgeKey, { pr: primaryPr }, 240),
        cacheSet(backupBadgeKey, { pr: primaryPr }, 7 * 86400)
      ])
    );
  }

  return { pkg: fastPkg, inflightPr: primaryPr };
}

export async function getPackagesBatch(ids: string[]): Promise<PackageSummary[]> {
  return (await getCatalogBatch(ids)).items;
}

export async function getCatalogBatch(ids: string[]) {
  const cleaned = Array.from(
    new Set(
      ids
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 128)
    )
  ).slice(0, 100);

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
  return { items: results, catalogUpdatedAt: cat.lastModified };
}

export async function getSitemapShardMeta() {
  const cat = await ensureCatalogReady();
  return { totalPackages: cat.totalPackages, shardCount: LEGACY_BUCKETS };
}

// Scope each rendered URL set to its own immutable catalog, including during
// a background swap. A retired SQLite handle and its XML can be collected together.
const SITEMAP_IDS_CACHE_KEY = 'sitemap-ids:v1';
const sitemapCache = new WeakMap<CatalogState, ReturnType<typeof buildSitemapSnapshot>>();
let sharedSitemapMemo: { lastModifiedMs: number; snapshot: ReturnType<typeof buildSitemapSnapshot> } | null = null;

function extractSortedCatalogIds(cat: CatalogState): string[] {
  const rows = cat.db.prepare('SELECT id FROM packages ORDER BY id').all() as Array<{ id: string }>;
  if (rows.length !== cat.totalPackages) throw new Error('Incomplete sitemap catalog');
  return rows.map(row => row.id);
}

function syncSharedSitemapCache(cat: CatalogState, precomputedIds?: string[]): void {
  if (cat.sourceVersion === 'fixture') return;
  const lastModifiedMs = Date.parse(cat.lastModified) || 0;
  if (lastModifiedMs <= 0) return;
  try {
    const ids = precomputedIds ?? extractSortedCatalogIds(cat);
    scheduleDetached(cacheSet(SITEMAP_IDS_CACHE_KEY, { lastModifiedMs, ids }, 86_400));
  } catch {
    // Best-effort cross-instance cache sync
  }
}

export async function getSitemapSnapshot() {
  const cat = await ensureCatalogReady();
  const localMs = Date.parse(cat.lastModified) || 0;
  if (cat.sourceVersion !== 'fixture') {
    const shared = await cacheGet<{ lastModifiedMs: number; ids: string[] }>(SITEMAP_IDS_CACHE_KEY);
    if (shared && shared.lastModifiedMs > localMs && Array.isArray(shared.ids) && shared.ids.length > 0) {
      if (!sharedSitemapMemo || sharedSitemapMemo.lastModifiedMs !== shared.lastModifiedMs) {
        sharedSitemapMemo = {
          lastModifiedMs: shared.lastModifiedMs,
          snapshot: buildSitemapSnapshot(shared.ids)
        };
      }
      return sharedSitemapMemo.snapshot;
    }
  }
  const previous = sitemapCache.get(cat);
  if (previous) return previous;
  const ids = extractSortedCatalogIds(cat);
  const snapshot = buildSitemapSnapshot(ids);
  sitemapCache.set(cat, snapshot);
  syncSharedSitemapCache(cat, ids);
  return snapshot;
}

export async function getIndexNowCatalog() {
  const cat = await ensureCatalogReady();
  const rows = cat.db.prepare('SELECT id, latest_version FROM packages ORDER BY id')
    .all() as Array<{ id: string; latest_version: string }>;
  if (!rows.length || rows.length !== cat.totalPackages) throw new Error('Incomplete catalog snapshot');
  return {
    catalogLastModified: new Date(cat.lastModified).toISOString(),
    totalPackages: rows.length,
    packages: Object.fromEntries(rows.map(row => [row.id, row.latest_version]))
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

export async function getRelatedPackagesFast(pkg: PackageSummary): Promise<PackageSummary[]> {
  return findRelatedPackages(await ensureCatalogReady(), pkg, new Map());
}

export async function getCatalogHubSliceFast(category: string | null, page: number) {
  const cat = await ensureCatalogReady();
  return readCatalogSlice(cat, category, null, CATALOG_PAGE_SIZE, (page - 1) * CATALOG_PAGE_SIZE);
}

// Use one deterministic order for server HTML and the interactive listing.
// Many packages have identical display names, particularly localized editions.
function readCatalogSlice(
  cat: CatalogState,
  category: string | null,
  publisher: string | null,
  limit: number,
  offset: number,
  prByPkg: Map<string, InflightPrItem> = new Map()
) {
  const { rows, total } = readCatalogRows(cat.db, category, publisher, limit, offset);
  return {
    items: rows.map((r) => mapPackageRow(r, prByPkg.get(r.id.toLowerCase()) ?? null)),
    total
  };
}

function snapshotStatus(snap: PrSnapshot): OverviewResponse['status'] {
  return Date.now() - snap.fetchedAtMs >= PR_STALE_INTERVAL_MS || retryAfter > Date.now()
    ? 'stale' : snap.complete ? 'fresh' : 'partial';
}

export async function getRecentUpdates(): Promise<UpdatesResponse> {
  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat, SNAPSHOT_GRACE_MS);
  const stmt = cat.db.prepare('SELECT latest_version, category FROM packages WHERE id = ? COLLATE NOCASE');
  const sample = updateSample([...snap.newlyAddedPrs, ...snap.recentMergedPrs], snap.inflightPrs,
    id => stmt.get(id) as unknown as Pick<DbPackageRow, 'latest_version' | 'category'> | undefined);
  return { status: snapshotStatus(snap), syncedAt: snap.syncedAt, catalogUpdatedAt: cat.lastModified, ...sample };
}

export async function getOverviewData(forceRefresh = false): Promise<OverviewResponse> {
  let cat = await ensureCatalogReady();
  const awaitCatalogRefresh = async (refresh: Promise<void>, graceMs: number) => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, graceMs);
      refresh.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        () => {
          clearTimeout(timer);
          resolve();
        }
      );
    });
    if (catalogState) cat = catalogState;
  };

  if (cat.sourceVersion !== 'fixture') {
    const canForceOrigin =
      forceRefresh &&
      !process.env.VITEST &&
      Date.now() - lastForceOriginCheckAtMs > CATALOG_FORCE_REFRESH_COOLDOWN_MS;
    if (canForceOrigin) {
      if (catalogRefreshPromise) {
        await awaitCatalogRefresh(catalogRefreshPromise, 4000);
      }
      if (!catalogRefreshPromise && Date.now() - lastForceOriginCheckAtMs > CATALOG_FORCE_REFRESH_COOLDOWN_MS) {
        lastForceOriginCheckAtMs = Date.now();
        await awaitCatalogRefresh(startCatalogRefresh(true), 8000);
      }
    } else if (catalogRefreshPromise) {
      await awaitCatalogRefresh(catalogRefreshPromise, forceRefresh ? 8000 : 850);
    }
  }
  const snap = await ensurePrSnapshot(cat, SNAPSHOT_GRACE_MS);

  const sortedQueue = [...snap.inflightPrs].sort((a, b) => {
    const stageOrder = (s: string) =>
      s === 'moderator' ? 1 : s === 'publishing' ? 2 : s === 'validating' ? 3 : 4;
    const diff = stageOrder(a.stage) - stageOrder(b.stage);
    if (diff !== 0) return diff;
    return (a.queueRank ?? 999999) - (b.queueRank ?? 999999);
  });

  const c = snap.globalCounts;
  const lookup = cat.db.prepare('SELECT latest_version FROM packages WHERE id = ? COLLATE NOCASE');
  const withCatalog = (item: RecentMergedPrItem) => {
    const current = lookup.get(item.packageId) as { latest_version: string } | undefined;
    const publishedVersion = current?.latest_version ?? null;
    return { ...item, publishedVersion, publication: publicationOf({ ...item, publishedVersion }) };
  };
  const pendingCdnMergedCount = sortedQueue.filter(i => i.mergedAt && publicationOf(i) === 'pending').length;
  const publishingTotal = c.openApproved;
  const moderatorTotal = c.moderatorUpdate + c.moderatorNewPkg;
  const netDelta24h = c.opened24h === null || c.closedUnmerged24h === null
    ? null : c.opened24h - c.merged24h - c.closedUnmerged24h;
  const netDelta7d = snap.dailySeries.reduce(
    (sum, pt) =>
      sum +
      (typeof pt.netBacklogDelta === 'number'
        ? pt.netBacklogDelta
        : pt.openedCount - pt.mergedCount - (pt.closedUnmergedCount ?? 0)),
    0
  );

  let weatherStatus: 'clear' | 'busy' | 'congested' = 'clear';
  if (c.moderatorUpdate > 80 || snap.p50UpdateMinutes > 600) {
    weatherStatus = 'congested';
  } else if (moderatorTotal > 1500 || (netDelta24h ?? 0) > 40) {
    weatherStatus = 'busy';
  }

  return {
    status: snapshotStatus(snap),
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
      pendingCdn: pendingCdnMergedCount,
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
      newPkgEtaMinDays: null,
      newPkgEtaMaxDays: null,
      updateSamples: snap.updateSamples,
      newPkgSamples: snap.newPkgSamples,
      netDelta7d: snap.dailySeries.length ? netDelta7d : null,
      p50UpdateMinutes: snap.updateSamples ? snap.p50UpdateMinutes : null,
      p90UpdateMinutes: snap.updateSamples ? snap.p90UpdateMinutes : null,
      p50NewPkgMinutes: snap.newPkgSamples ? snap.p50NewPkgMinutes : null,
      p90NewPkgMinutes: snap.newPkgSamples ? snap.p90NewPkgMinutes : null,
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
      return deduped.map(withCatalog);
    })(),
    newlyAdded: snap.newlyAddedPrs.slice(0, 8).map(withCatalog),
    queueItems: sortedQueue.slice(0, 20)
  };
}

export async function searchUnified(
  rawQuery: string,
  limit = 16,
  localOnly = false,
  locale: 'zh' | 'en' = 'en'
): Promise<UnifiedSearchResponse> {
  limit = Math.max(1, Math.min(50, Math.floor(limit)));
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

  const snap = localOnly ? prSnapshotState : await peekPrSnapshotNonBlocking(cat);
  const inflightList = snap?.inflightPrs ?? [];

  const { rows: pkgRows, correction } = searchCatalogRows(cat.db, q, { limit, locale });

  const lowerQ = q.toLowerCase();
  const localPrs = inflightList.filter(
    (p) =>
      p.packageId.toLowerCase().includes(lowerQ) ||
      p.title.toLowerCase().includes(lowerQ) ||
      p.author.toLowerCase().includes(lowerQ)
  );

  // Protect GitHub's 30 req/min Search API quota & deliver <25ms instant search when local FTS5 matches
  let remotePrItems: InflightPrItem[] = [];
  if (!localOnly && pkgRows.length < 3 && localPrs.length === 0 && q.length >= 3) {
    try {
      const fullSnap = snap ?? (await ensurePrSnapshot(cat));
      const remoteRes = await searchRemoteOpenPrs(`${q.replace(/"/g, '')} in:title`, cat, fullSnap, 6);
      remotePrItems = remoteRes.items;
    } catch (error) {
      if (!pkgRows.length || !(error instanceof UpstreamUnavailable)) throw error;
    }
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
    if (!prByPkg.has(pr.packageId.toLowerCase())) {
      prByPkg.set(pr.packageId.toLowerCase(), pr);
    }
  }

  const packages: PackageSummary[] = pkgRows.map((r) =>
    mapPackageRow(r, prByPkg.get(r.id.toLowerCase()) ?? null)
  );

  const seenIds = new Set(packages.map((p) => p.id.toLowerCase()));
  for (const pr of prs) {
    if (
      !seenIds.has(pr.packageId.toLowerCase()) &&
      !pr.publishedVersion && pr.lane === 'newpkg' &&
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
    ...(correction ? { correction } : {}),
    packages: packages.slice(0, limit),
    prs
  };
}

export async function listCatalogPackages(opts: {
  locale?: 'zh' | 'en';
  category?: string;
  mode?: string;
  publisher?: string;
  command?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: PackageSummary[]; total: number; partial?: boolean; upstreamTotal?: number; snapshotFresh: boolean }> {
  const limit = Math.min(60, Math.max(1, Math.floor(opts.limit ?? 24)));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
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
  // Empty lists and missing PR overlays carry no item-level freshness signal.
  // Check the snapshots used for this response, even if a refresh finished meanwhile.
  const snapshotFresh = () => cat === catalogState && !!snap && snap === prSnapshotState && snapshotStatus(snap) === 'fresh';

  const prByPkg = new Map<string, InflightPrItem>();
  for (const pr of snap?.inflightPrs ?? []) {
    if (!prByPkg.has(pr.packageId.toLowerCase())) {
      prByPkg.set(pr.packageId.toLowerCase(), pr);
    }
  }

  if (needsBlockingSnap && snap) {
    const lookup = cat.db.prepare('SELECT * FROM packages WHERE id = ? COLLATE NOCASE');
    const byId = new Map<string, PackageSummary>();
    for (const pr of snap.inflightPrs) {
      const id = pr.packageId;
      const key = id.toLowerCase();
      if (!isValidWinGetPackageId(id) || pr.lane === 'removal' || byId.has(key)) continue;
      const row = lookup.get(id) as unknown as DbPackageRow | undefined;
      if ((mode === 'unlisted') === !!row) continue;
      if (!row && pr.lane !== 'newpkg') continue;
      const pkg: PackageSummary = row ? mapPackageRow(row, pr) : {
        id, ...friendlyNameFromId(id), moniker: null, latestVersion: null,
        tags: ['unlisted', 'new-package'], commands: [], category: 'other', inflight: pr
      };
      if (category && pkg.category !== category) continue;
      if (publisher && pkg.publisher.toLowerCase() !== publisher.toLowerCase()) continue;
      if (command && ![pkg.moniker, ...pkg.commands].some(c =>
        c?.replace(/\.exe$/i, '').toLowerCase() === command.toLowerCase())) continue;
      if (q && ![id, pkg.name, pkg.moniker, pr.title, ...pkg.tags, ...pkg.commands, row?.search_blob]
          .some(value => value?.toLowerCase().includes(q.toLowerCase()))) continue;
      byId.set(key, pkg);
    }
    const matched = Array.from(byId.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en'));
    return {
      items: matched.slice(offset, offset + limit), total: matched.length, partial: true,
      snapshotFresh: snapshotFresh(),
      upstreamTotal: mode === 'unlisted' ? snap.globalCounts.moderatorNewPkg : snap.globalCounts.totalOpen
    };
  }

  if (command) {
    const safeCmdToken = command.replace(/["%_\\]/g, '');
    if (!safeCmdToken) return { items: [], total: 0, snapshotFresh: snapshotFresh() };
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
      .map((r) => mapPackageRow(r, prByPkg.get(r.id.toLowerCase()) ?? null))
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
      snapshotFresh: snapshotFresh(),
      total: matched.length
    };
  }

  if (q) {
    const result = searchCatalogRows(cat.db, q, {
      category, publisher, limit, offset, count: true, locale: opts.locale
    });
    const items = result.rows.map(r => mapPackageRow(r, prByPkg.get(r.id.toLowerCase()) ?? null));
    let total = result.total ?? items.length;

    // Only hit remote GitHub Search API when local SQLite FTS5 has zero published matches
    // (e.g. user searched an unlisted pending package like zktww.ChatGPTInstaller)
    if (items.length === 0 && offset === 0 && !category && !publisher && q.length >= 3) {
      const fullSnap = snap ?? (await ensurePrSnapshot(cat));
      const remote = await searchRemoteOpenPrs(`${q.replace(/"/g, '')} in:title`, cat, fullSnap, 4);
      const seen = new Set(items.map((p) => p.id.toLowerCase()));
      for (const pr of remote.items) {
        if (!pr.publishedVersion && pr.lane === 'newpkg' && isValidWinGetPackageId(pr.packageId) && !seen.has(pr.packageId.toLowerCase())) {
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

    return { items: items.slice(0, limit), total, snapshotFresh: snapshotFresh() };
  }

  return { ...readCatalogSlice(cat, category, publisher, limit, offset, prByPkg), snapshotFresh: snapshotFresh() };
}

function findRelatedPackages(
  cat: CatalogState,
  pkgSummary: PackageSummary,
  prByPkg: Map<string, InflightPrItem>
): PackageSummary[] {
  const relatedMap = new Map<string, PackageSummary>();
  const alternatives = guidesForPackage(pkgSummary.id).flatMap(guide => guide.choices.map(choice => choice.id));
  const candidates = new Set([...relatedBranchIds(cat.db, pkgSummary.id).slice(0, 3), ...alternatives]);
  if (candidates.size) {
    const lookup = cat.db.prepare('SELECT * FROM packages WHERE id = ? COLLATE NOCASE');
    for (const id of candidates) {
      if (id.toLowerCase() === pkgSummary.id.toLowerCase()) continue;
      const row = lookup.get(id) as unknown as DbPackageRow | undefined;
      if (row) relatedMap.set(row.id, mapPackageRow(row, prByPkg.get(row.id) ?? null));
      if (relatedMap.size >= 4) break;
    }
  }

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
           ORDER BY CASE WHEN p.category = ? THEN 0 ELSE 1 END, bm25(packages_fts), p.id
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
  packageId: string,
  requestedPr?: number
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
  const snapMerged = dedupeMergedItems([
    ...(snap?.recentMergedPrs ?? []),
    ...(snap?.newlyAddedPrs ?? [])
  ])
    .filter((m) => m.packageId.toLowerCase() === lowerId)
    .slice(0, 8);

  const resolveInflightPrs = async (): Promise<InflightPrItem[]> => {
    if (snapInflight.length > 0 || !isValidWinGetPackageId(packageId)) return snapInflight;
    const pkgPrKey = `pkg-prs:v6:${lowerId}`;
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

  const resolveMergedPrs = async (allowUnlisted = false): Promise<RecentMergedPrItem[]> => {
    if (snapMerged.length > 0 || (!pkgRow && !allowUnlisted) || !isValidWinGetPackageId(packageId)) {
      return snapMerged;
    }
    const pkgHistKey = `pkg-merged:v5:${lowerId}`;
    const cachedHist = await cacheGet<RecentMergedPrItem[]>(pkgHistKey);
    if (cachedHist !== null) {
      return cachedHist;
    }
    const targetQueryId = pkgRow?.id ?? packageId;
    const histJson = await fetchJsonSafe<GitHubSearchResponse>(
      `https://api.github.com/search/issues?q=${encodeURIComponent(
        `repo:${WINGET_REPO} is:pr is:merged "${targetQueryId}" in:title`
      )}&sort=updated&order=desc&per_page=5`,
      {
        headers: buildGitHubHeaders(),
        signal: AbortSignal.timeout(1500)
      },
      { slimPulls: true }
    );
    if (!histJson) return [];
    const lookupPub = () =>
      pkgRow ? { name: pkgRow.name, latest_version: pkgRow.latest_version } : null;
    const items = (histJson.items ?? [])
      .map((item) => mapMergedPrItem(item, lookupPub))
      .filter((m) => m.packageId.toLowerCase() === lowerId);
    scheduleDetached(cacheSet(pkgHistKey, items, items.length > 0 ? 1800 : 600));
    return items;
  };

  // Shared links may refer to merged or closed PRs outside the recent snapshot.
  // A matching package ID is required before using a PR as evidence.
  const [catalogManifest, candidates, initialMergedPrs, linkedPr] = await Promise.all([
    pkgRow
      ? fetchManifestMetadata(WINGET_REPO, pkgRow.id, pkgRow.latest_version)
      : Promise.resolve(null),
    pkgRow || snapMerged.length ? resolveInflightPrs().catch(() => snapInflight)
      : requestedPr ? Promise.resolve(snapInflight) : resolveInflightPrs(),
    resolveMergedPrs(false),
    requestedPr ? linkedPullRequest(packageId, requestedPr).catch(error => {
      if (!pkgRow && !snapInflight.length && !snapMerged.length) throw error;
      return undefined;
    }) : undefined
  ]);

  // A stale or unrelated deep link must not hide a valid first submission.
  const inflightPrs = requestedPr && !pkgRow && !linkedPr && !candidates.length && !initialMergedPrs.length
    ? await resolveInflightPrs() : candidates;
  const recentMergedPrs =
    !pkgRow && !linkedPr && !inflightPrs.length && !initialMergedPrs.length
      ? await resolveMergedPrs(true)
      : initialMergedPrs;
  const pendingMergedTargetVer =
    !pkgRow && recentMergedPrs[0]?.targetVersion ? recentMergedPrs[0].targetVersion : null;
  const manifest =
    catalogManifest ??
    (pendingMergedTargetVer
      ? await fetchManifestMetadata(
          WINGET_REPO,
          recentMergedPrs[0].packageId,
          pendingMergedTargetVer
        ).catch(() => null)
      : null);

  const canonicalId = pkgRow?.id ?? linkedPr?.packageId ?? inflightPrs[0]?.packageId ?? recentMergedPrs[0]?.packageId;
  if (!canonicalId) return null;
  const parts = canonicalId.split('.');
  const pendingInflight =
    inflightPrs[0] ?? (recentMergedPrs[0] ? mergedItemToInflight(recentMergedPrs[0], null) : null);
  const pkgSummary: PackageSummary = pkgRow
    ? mapPackageRow(pkgRow, inflightPrs[0] ?? null)
    : {
        id: canonicalId,
        name:
          manifest?.packageName ||
          manifest?.packageNameZh ||
          recentMergedPrs[0]?.packageName ||
          parts.slice(1).join(' ') ||
          canonicalId,
        publisher: manifest?.publisher || parts[0] || 'Community',
        moniker: null,
        latestVersion: null,
        tags: ['unlisted', 'new-package'],
        commands: manifest?.commands ?? [],
        category: 'other',
        inflight: pendingInflight
      };

  const prByPkg = new Map<string, InflightPrItem>();
  for (const pr of snap?.inflightPrs ?? []) {
    if (!prByPkg.has(pr.packageId)) prByPkg.set(pr.packageId, pr);
  }
  const relatedPackages = findRelatedPackages(cat, pkgSummary, prByPkg);

  return {
    package: pkgSummary,
    catalogUpdatedAt: cat.lastModified,
    linkedPr,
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
    const res = await githubFetch('https://api.github.com/graphql', {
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
      signal: AbortSignal.timeout(githubTimeout(3000))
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
        signal: AbortSignal.timeout(githubTimeout(3000))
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

// Keep the optional archive off the critical path. On a cold start the web
// client can retry once while the same worker finishes loading it.
async function etaInputs(pr: InflightPrItem, snap: PrSnapshot | null, waitMs: number) {
  if (!inNewPackageReview(pr)) return {};
  let archive: EtaArchive | null = null;
  let stats = snap;
  const refresh = (!snap || snapshotStatus(snap) === 'stale') && prRefreshPromise
    ? prRefreshPromise.then(fresh => { stats = fresh; }).catch(() => undefined) : null;
  const pending = getEtaArchive().then(async data => {
    archive = data;
    // A full 30-day sample is independent of the live 7-day fallback.
    if (!data?.merges) await refresh;
    return true;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ready = await Promise.race([
    pending,
    new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), waitMs); })
  ]);
  clearTimeout(timer);
  if (!ready) scheduleDetached(pending);
  const sample = stats ? {
    syncedAt: stats.syncedAt, newPkgSamples: stats.newPkgSamples,
    newPkgDurationsSeconds: stats.newPkgDurationsSeconds, stale: snapshotStatus(stats) === 'stale'
  } : null;
  return { newPackageEta: newPackageEta(pr, sample, archive), ...(!ready ? { etaPending: true } : {}) };
}

export async function getPrDiagnosis(prNumber: number, etaWaitMs = 300): Promise<PrEstimatorResponse | null> {
  // Run fast PR lookup, SQLite catalog init, and non-blocking snapshot lookup CONCURRENTLY
  const [target, cat, fastSnap] = await Promise.all([
    getPrBadgeTarget(prNumber),
    ensureCatalogReady(),
    peekPrSnapshotNonBlocking()
  ]);
  if (!target) return null;
  const pr = { ...target };

  const snap = prSnapshotState ?? fastSnap;

  // Ensure ETA fields are populated when getPrBadgeTarget ran before snapshot was warm
  if (
    snap && !pr.publication && pr.estimatedWaitMinutes === null &&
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

  const velocityPerHour = !snap ? null :
    pr.lane === 'newpkg'
      ? Number((snap.newPkgDailyRate / 24).toFixed(2))
      : snap.updateHourlyRate;

  const hasValidPkg = isValidWinGetPackageId(pr.packageId);
  let fixCommand: string | null = null;
  if (pr.stage === 'blocked' && !pr.publication) {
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
    ...await etaInputs(pr, snap, etaWaitMs),
    pr,
    package: pkgRow ? mapPackageRow(pkgRow, pr) : null,
    aheadInLane,
    passedInLane,
    velocityPerHour,
    newPkg7dDailyRate: snap?.newPkg7dDailyRate ?? null,
    newPkg30dDailyRate: snap?.newPkg30dDailyRate ?? null,
    mergedNewPkg7d: snap?.globalCounts.mergedNewPkg7d ?? null,
    mergedNewPkg30d: snap?.globalCounts.mergedNewPkg30d ?? null,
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
            { headers: buildGitHubHeaders() },
            { slimPulls: true }
          );
          const pkgLookupStmt = cat.db.prepare(
            `SELECT name, latest_version FROM packages WHERE id = ? COLLATE NOCASE`
          );
          const lookupPub = (pkgId: string) => {
            const row = pkgLookupStmt.get(pkgId) as
              | { name: string; latest_version: string }
              | undefined;
            return row ?? null;
          };
          if (!Array.isArray(json?.items) || json.incomplete_results) throw new UpstreamUnavailable();
          const items = json.items.map((pr) => mapMergedPrItem(pr, lookupPub));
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
  const perPage = Math.min(50, Math.max(10, Math.floor(opts.perPage ?? 20)));
  const requestedPage = Math.max(1, Math.floor(opts.page ?? 1));

  const cat = await ensureCatalogReady();
  // 1. Direct #PR number or GitHub Pull Request URL
  if (q) {
    const exactPrNum = extractPrNumberInput(q);
    if (exactPrNum !== null) {
      const pr = await getPrBadgeTarget(exactPrNum);
      return {
        items: pr ? [pr] : [],
        total: pr ? 1 : 0,
        page: 1,
        perPage,
        totalPages: 1
      };
    }
  }

  const snap = await ensurePrSnapshot(cat);
  // Every page, including the first, must use the same upstream ordering.
  const cacheKey = `queue-page:v5:${filter}:${sort}:${q.toLowerCase()}:${requestedPage}:${perPage}`;
  const cached = await cacheGet<PaginatedQueueResponse>(cacheKey);
  if (cached) return cached;

  const pkgLookupStmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ? COLLATE NOCASE`);
  const lookupPublished = (pkgId: string) => {
    const row = pkgLookupStmt.get(pkgId) as { name: string; latest_version: string } | undefined;
    return row ?? null;
  };

  // Unfiltered REST pagination can traverse the entire open queue.
  if (!q && filter === 'all') {
    const total = snap.globalCounts.totalOpen;
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const page = Math.min(requestedPage, totalPages);
    const direction = sort === 'newest' ? 'desc' : 'asc';

    const rawPulls = await fetchJsonSafe<GitHubRestPr[]>(
      `https://api.github.com/repos/${WINGET_REPO}/pulls?state=open&sort=created&direction=${direction}&per_page=${perPage}&page=${page}`,
      { headers: buildGitHubHeaders() },
      { slimPulls: true }
    );

    if (rawPulls && (rawPulls.length > 0 || total === 0)) {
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
            item.rankSource = 'estimated';
            item.laneTotal = snap.globalCounts.moderatorNewPkg;
          } else {
            const approxRank = Math.min(
              snap.globalCounts.moderatorUpdate,
              Math.max(1, Math.round((globalPos / Math.max(1, total)) * snap.globalCounts.moderatorUpdate))
            );
            item.queueRank = approxRank;
            item.rankSource = 'estimated';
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
    { headers: buildGitHubHeaders() },
    { slimPulls: true }
  );

  if (searchJson && Array.isArray(searchJson.items)) {
    const rawTotal =
      typeof searchJson.total_count === 'number' ? searchJson.total_count : searchJson.items.length;

    const mapped: InflightPrItem[] = [];
    let exactRankLookups = 0;

    for (let i = 0; i < searchJson.items.length; i++) {
      const raw = searchJson.items[i];
      const existing = snap.inflightPrs.find((p) => p.prNumber === raw.number);
      if (existing?.rankSource === 'exact' && existing.queueRank && matchesQueueFilter(existing)) {
        mapped.push(existing);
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
        item.rankSource = 'exact';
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
            item.rankSource = 'exact';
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
        rank: item.queueRank,
        updateHourlyRate: snap.updateHourlyRate,
        newPkg7dDailyRate: snap.newPkg7dDailyRate,
        newPkg30dDailyRate: snap.newPkg30dDailyRate
      });
      item.estimatedWaitMinutes = eta.estimatedWaitMinutes;
      item.etaMinMinutes = eta.etaMinMinutes;
      item.etaMaxMinutes = eta.etaMaxMinutes;
      item.etaConfidence = eta.etaConfidence;

      // GitHub has already applied the filter. Dropping a row here breaks page boundaries.
      mapped.push(item);
    }

    // Merged PRs are a separate feed. Prepending them would displace open rows on page one.
    const finalItems = mapped;
    const finalTotal = Math.min(rawTotal, maxSearchPages * perPage);
    const finalTotalPages = Math.max(
      1,
      Math.min(maxSearchPages, Math.ceil(finalTotal / perPage))
    );

    if (safePage > finalTotalPages) return queryQueuePage({ ...opts, page: finalTotalPages });
    const out: PaginatedQueueResponse = {
      items: finalItems,
      total: finalTotal,
      upstreamTotal: rawTotal,
      partial: finalTotal < rawTotal || searchJson.incomplete_results,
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
    if (item.mergedAt) return false;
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

  fallbackFiltered.sort((a, b) => (order === 'desc' ? -1 : 1) *
    (Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.prNumber - b.prNumber));
  const totalPages = Math.max(1, Math.ceil(fallbackFiltered.length / perPage));
  const safeFallbackPage = Math.min(requestedPage, totalPages);
  return {
    items: fallbackFiltered.slice((safeFallbackPage - 1) * perPage, safeFallbackPage * perPage),
    total: fallbackFiltered.length,
    partial: true,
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
  const snap = await refreshSnapshot(cat);
  return {
    openSynced: snap.globalCounts.totalOpen,
    mergedSynced: snap.recentMergedPrs.length,
    totalPackages: cat.totalPackages,
    syncedAt: snap.syncedAt
  };
}
