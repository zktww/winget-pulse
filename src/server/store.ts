import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { getCache, metric, waitUntil } from '@vercel/functions';
import { unzipSync } from 'fflate';
import type {
  DailyThroughputPoint,
  InflightPrItem,
  OverviewResponse,
  PackageCategory,
  PackageDetailResponse,
  PackageSummary,
  PrEstimatorResponse,
  RecentMergedPrItem,
  UnifiedSearchResponse
} from '../shared/types';
import {
  assignFifoRanksAndEtas,
  classifyPrLabels,
  computePercentile,
  inferPackageCategory,
  parsePrTitleAndPaths
} from './classifier.js';
import { fetchManifestMetadata } from './manifest-fetcher.js';

const WINGET_REPO = process.env.WINGET_REPO || 'microsoft/winget-pkgs';
const CDN_MSIX_URL =
  process.env.WINGET_CDN_MSIX_URL || 'https://cdn.winget.microsoft.com/cache/source2.msix';

const CATALOG_CHECK_INTERVAL_MS = 15 * 60 * 1000; // Check Microsoft CDN ETag every 15 mins
const PR_STALE_INTERVAL_MS = 3 * 60 * 1000; // Refresh GitHub PR queue every 3 mins in background

interface CatalogState {
  db: DatabaseSync;
  etag: string;
  lastModified: string;
  sourceVersion: string;
  totalPackages: number;
  lastCheckedAtMs: number;
}

interface PrSnapshot {
  syncedAt: string;
  fetchedAtMs: number;
  inflightPrs: InflightPrItem[];
  recentMergedPrs: RecentMergedPrItem[];
  dailySeries: DailyThroughputPoint[];
  closedUnmerged24h: number;
  updateHourlyRate: number;
  newPkgDailyRate: number;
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
  html_url: string;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
  user: { login: string } | null;
  labels: Array<{ name: string }>;
}

let catalogState: CatalogState | null = null;
let catalogInitPromise: Promise<CatalogState> | null = null;
let catalogRefreshInFlight = false;

let prSnapshotState: PrSnapshot | null = null;
let prRefreshPromise: Promise<PrSnapshot> | null = null;

function resolveBundledDataDir(): string {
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
      `SELECT m.package AS pkg_rowid, t.tag AS tag
       FROM tags2_map m
       JOIN tags2 t ON t.rowid = m.tag`
    )
    .all() as Array<{ pkg_rowid: number; tag: string }>;

  const cmdMapRows = rawDb
    .prepare(
      `SELECT m.package AS pkg_rowid, c.command AS cmd
       FROM commands2_map m
       JOIN commands2 c ON c.rowid = m.command`
    )
    .all() as Array<{ pkg_rowid: number; cmd: string }>;

  rawDb.close();

  const tagsByRow = new Map<number, string[]>();
  for (const r of tagMapRows) {
    let list = tagsByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      tagsByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 8) list.push(r.tag);
  }

  const cmdsByRow = new Map<number, string[]>();
  for (const r of cmdMapRows) {
    let list = cmdsByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      cmdsByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 5) list.push(r.cmd);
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
    CREATE INDEX idx_packages_category ON packages(category);
    CREATE INDEX idx_packages_moniker ON packages(moniker);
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
    const tags = tagsByRow.get(p.rowid) ?? [];
    const cmds = cmdsByRow.get(p.rowid) ?? [];
    const category = inferPackageCategory(p.id, p.name, tags);
    const searchBlob = [...tags, ...cmds].join(' ');
    insertStmt.run(
      p.id,
      p.name,
      publisher,
      p.moniker || null,
      p.latest_version,
      JSON.stringify(tags),
      JSON.stringify(cmds),
      category,
      searchBlob
    );
  }
  targetDb.exec(`INSERT INTO packages_fts(packages_fts) VALUES('rebuild')`);
  targetDb.exec('COMMIT');

  return { db: targetDb, totalPackages: pkgRows.length };
}

async function fetchLiveCatalogState(): Promise<CatalogState> {
  const startedAt = performance.now();
  try {
    const res = await fetch(CDN_MSIX_URL, {
      headers: { 'User-Agent': 'WinGet-Pulse/0.2 (+https://winget.zktww.cn)' }
    });
    if (!res.ok) {
      throw new Error(`CDN source2.msix HTTP ${res.status}`);
    }
    const etag = (res.headers.get('etag') ?? '').replace(/"/g, '');
    const lastModified = res.headers.get('last-modified') ?? new Date().toUTCString();
    const sourceVersion = res.headers.get('x-ms-meta-sourceversion') ?? 'live';
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { db, totalPackages } = buildCatalogDbFromMsixBytes(bytes);

    metric('pulse.catalog_sync', 1, { outcome: 'updated' });
    metric('pulse.catalog_sync.duration_ms', Math.round(performance.now() - startedAt));

    return {
      db,
      etag,
      lastModified,
      sourceVersion,
      totalPackages,
      lastCheckedAtMs: Date.now()
    };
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
            headers: { 'User-Agent': 'WinGet-Pulse/0.2' }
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
          try {
            prev?.db.close();
          } catch {
            // Ignore close error
          }
        } catch (err) {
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
        // Outside Vercel runtime, promise continues asynchronously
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
          // Use fallback meta
        }
      }
      const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM packages`).get() as { cnt: number };
      catalogState = {
        db,
        etag: meta.etag,
        lastModified: meta.lastModified,
        sourceVersion: meta.sourceVersion,
        totalPackages: cntRow?.cnt ?? meta.totalPackages,
        // Trigger a non-blocking ETag check shortly after cold-start boot
        lastCheckedAtMs: Date.now() - CATALOG_CHECK_INTERVAL_MS + 5_000
      };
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
    'User-Agent': 'WinGet-Pulse/0.2 (+https://winget.zktww.cn)',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetch7DayMetricsViaGraphql(
  token: string
): Promise<{ dailySeries: DailyThroughputPoint[]; closedUnmerged24h: number } | null> {
  const days: Array<{ isoDate: string; label: string }> = [];
  for (let d = 6; d >= 0; d--) {
    const dt = new Date(Date.now() - d * 86400_000);
    const isoDate = dt.toISOString().slice(0, 10);
    days.push({ isoDate, label: isoDate.slice(5) });
  }
  const yesterdayIso = new Date(Date.now() - 86400_000).toISOString();

  const aliases = days
    .map(
      (d, i) => `
      m${i}: search(query: "repo:${WINGET_REPO} is:pr is:merged merged:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
      o${i}: search(query: "repo:${WINGET_REPO} is:pr created:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
      np${i}: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
    `
    )
    .join('\n');

  const query = `query { ${aliases} closedUnmerged: search(query: "repo:${WINGET_REPO} is:pr is:closed is:unmerged closed:>=${yesterdayIso}", type: ISSUE) { issueCount } }`;

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'WinGet-Pulse/0.2'
    },
    body: JSON.stringify({ query })
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { data?: Record<string, { issueCount?: number }> };
  if (!json.data) return null;

  const dailySeries = days.map((d, i) => {
    const mergedCount = json.data?.[`m${i}`]?.issueCount ?? 0;
    const openedCount = json.data?.[`o${i}`]?.issueCount ?? 0;
    const mergedNewPkgCount = json.data?.[`np${i}`]?.issueCount ?? 0;
    return {
      date: d.isoDate,
      label: d.label,
      openedCount,
      mergedCount,
      mergedUpdateCount: Math.max(0, mergedCount - mergedNewPkgCount),
      mergedNewPkgCount
    };
  });

  return {
    dailySeries,
    closedUnmerged24h: json.data.closedUnmerged?.issueCount ?? 0
  };
}

async function fetchLivePrSnapshot(cat: CatalogState): Promise<PrSnapshot> {
  const startedAt = performance.now();
  const token = process.env.GITHUB_TOKEN?.trim() ?? '';
  const headers = buildGitHubHeaders();
  const maxOpenPages = token ? 5 : 2;
  const maxClosedPages = token ? 2 : 1;

  try {
    const openPrs: GitHubRestPr[] = [];
    for (let page = 1; page <= maxOpenPages; page++) {
      const res = await fetch(
        `https://api.github.com/repos/${WINGET_REPO}/pulls?state=open&sort=created&direction=desc&per_page=100&page=${page}`,
        { headers }
      );
      if (!res.ok) {
        if (page === 1) throw new Error(`GitHub pulls HTTP ${res.status}`);
        break;
      }
      const batch = (await res.json()) as GitHubRestPr[];
      openPrs.push(...batch);
      if (batch.length < 100) break;
    }

    const closedPrs: GitHubRestPr[] = [];
    for (let page = 1; page <= maxClosedPages; page++) {
      const res = await fetch(
        `https://api.github.com/repos/${WINGET_REPO}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`,
        { headers }
      );
      if (!res.ok) break;
      const batch = (await res.json()) as GitHubRestPr[];
      closedPrs.push(...batch);
      if (batch.length < 100) break;
    }

    const graphqlStats = token ? await fetch7DayMetricsViaGraphql(token) : null;

    const pkgLookupStmt = cat.db.prepare(
      `SELECT name, latest_version FROM packages WHERE id = ?`
    );
    const lookupPublished = (pkgId: string) => {
      const row = pkgLookupStmt.get(pkgId) as
        | { name: string; latest_version: string }
        | undefined;
      return row ?? null;
    };

    const nowMs = Date.now();
    const mergedRaw = closedPrs.filter((p) => Boolean(p.merged_at));

    const recentMergedPrs: RecentMergedPrItem[] = mergedRaw.map((pr) => {
      const parsed = parsePrTitleAndPaths(pr.title);
      const labelNames = pr.labels.map((l) => l.name);
      const { lane } = classifyPrLabels(labelNames, pr.title, parsed.inferredLane, true);
      const waitMinutes = Math.max(
        1,
        Math.round((Date.parse(pr.merged_at!) - Date.parse(pr.created_at)) / 60000)
      );
      return {
        prNumber: pr.number,
        title: pr.title,
        packageId: parsed.packageId,
        targetVersion: parsed.targetVersion,
        author: pr.user?.login ?? 'ghost',
        lane,
        mergedAt: pr.merged_at!,
        waitMinutes,
        htmlUrl: pr.html_url
      };
    });

    // Fallback 7-day rollup when no GITHUB_TOKEN is configured
    let dailySeries: DailyThroughputPoint[] = graphqlStats?.dailySeries ?? [];
    if (dailySeries.length === 0) {
      const buckets = new Map<string, DailyThroughputPoint>();
      for (let d = 6; d >= 0; d--) {
        const isoDate = new Date(nowMs - d * 86400_000).toISOString().slice(0, 10);
        buckets.set(isoDate, {
          date: isoDate,
          label: isoDate.slice(5),
          openedCount: 0,
          mergedCount: 0,
          mergedUpdateCount: 0,
          mergedNewPkgCount: 0
        });
      }
      for (const p of openPrs) {
        const day = p.created_at.slice(0, 10);
        const b = buckets.get(day);
        if (b) b.openedCount++;
      }
      for (const m of recentMergedPrs) {
        const day = m.mergedAt.slice(0, 10);
        const b = buckets.get(day);
        if (b) {
          b.mergedCount++;
          if (m.lane === 'newpkg') b.mergedNewPkgCount++;
          else b.mergedUpdateCount++;
        }
      }
      dailySeries = Array.from(buckets.values());
    }

    const closedUnmerged24h =
      graphqlStats?.closedUnmerged24h ??
      closedPrs.filter(
        (p) => !p.merged_at && p.closed_at && nowMs - Date.parse(p.closed_at) <= 86400_000
      ).length;

    const latestDay = dailySeries[dailySeries.length - 1];
    const merged24hRows = recentMergedPrs.filter(
      (m) => nowMs - Date.parse(m.mergedAt) <= 86400_000
    );
    const mergedUpdate24h = Math.max(
      merged24hRows.filter((m) => m.lane !== 'newpkg').length,
      latestDay?.mergedUpdateCount ?? 24
    );
    const mergedNewPkg24h = Math.max(
      merged24hRows.filter((m) => m.lane === 'newpkg').length,
      latestDay?.mergedNewPkgCount ?? 10
    );

    const updateHourlyRate = Number(Math.max(1.5, mergedUpdate24h / 24).toFixed(1));
    const newPkgHourlyRate = Math.max(0.25, mergedNewPkg24h / 24);

    const rawInflight: InflightPrItem[] = openPrs.map((pr) => {
      const parsed = parsePrTitleAndPaths(pr.title);
      const labelNames = pr.labels.map((l) => l.name);
      const pub = lookupPublished(parsed.packageId);
      const classified = classifyPrLabels(labelNames, pr.title, parsed.inferredLane, false);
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
        queueRank: null,
        laneTotal: 0,
        estimatedWaitMinutes: null,
        labels: labelNames,
        blockingReason: classified.blockingReason,
        createdAt: pr.created_at,
        updatedAt: pr.updated_at,
        mergedAt: null,
        htmlUrl: pr.html_url
      };
    });

    // Include recently merged PRs (<= 50 mins) whose target version hasn't landed in source2.msix yet
    const openNums = new Set(rawInflight.map((i) => i.prNumber));
    for (const m of mergedRaw) {
      if (!m.merged_at || openNums.has(m.number)) continue;
      if ((nowMs - Date.parse(m.merged_at)) / 60000 > 50) continue;
      const parsed = parsePrTitleAndPaths(m.title);
      const pub = lookupPublished(parsed.packageId);
      if (pub && parsed.targetVersion && pub.latest_version === parsed.targetVersion) {
        continue;
      }
      const labelNames = m.labels.map((l) => l.name);
      const classified = classifyPrLabels(labelNames, m.title, parsed.inferredLane, true);
      rawInflight.push({
        prNumber: m.number,
        title: m.title,
        packageId: parsed.packageId,
        packageName: pub?.name ?? null,
        publishedVersion: pub?.latest_version ?? null,
        targetVersion: parsed.targetVersion,
        author: m.user?.login ?? 'ghost',
        stage: 'publishing',
        lane: classified.lane,
        queueRank: null,
        laneTotal: 0,
        estimatedWaitMinutes: 15,
        labels: [...labelNames, 'Merged · Pending CDN'],
        blockingReason: null,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
        mergedAt: m.merged_at,
        htmlUrl: m.html_url
      });
    }

    const inflightPrs = assignFifoRanksAndEtas(rawInflight, updateHourlyRate, newPkgHourlyRate);

    const updateWaits = recentMergedPrs
      .filter((r) => r.lane !== 'newpkg')
      .map((r) => r.waitMinutes);
    const newPkgWaits = recentMergedPrs
      .filter((r) => r.lane === 'newpkg')
      .map((r) => r.waitMinutes);

    const snapshot: PrSnapshot = {
      syncedAt: new Date().toISOString(),
      fetchedAtMs: Date.now(),
      inflightPrs,
      recentMergedPrs,
      dailySeries,
      closedUnmerged24h,
      updateHourlyRate,
      newPkgDailyRate: mergedNewPkg24h,
      p50UpdateMinutes: updateWaits.length > 0 ? computePercentile(updateWaits, 50) : 165,
      p90UpdateMinutes: updateWaits.length > 0 ? computePercentile(updateWaits, 90) : 640,
      p50NewPkgMinutes: newPkgWaits.length > 0 ? computePercentile(newPkgWaits, 50) : 5760,
      p90NewPkgMinutes: newPkgWaits.length > 0 ? computePercentile(newPkgWaits, 90) : 14400
    };

    metric('pulse.pr_sync', 1, { outcome: 'success' });
    metric('pulse.pr_sync.duration_ms', Math.round(performance.now() - startedAt));

    try {
      const cache = getCache();
      await cache.set('pr-snapshot:v2', snapshot, { ttl: 600 });
    } catch {
      // Ignore outside Vercel runtime
    }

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
    throw err;
  }
}

async function ensurePrSnapshot(cat: CatalogState): Promise<PrSnapshot> {
  if (prSnapshotState) {
    if (Date.now() - prSnapshotState.fetchedAtMs > PR_STALE_INTERVAL_MS && !prRefreshPromise) {
      prRefreshPromise = fetchLivePrSnapshot(cat)
        .then((fresh) => {
          prSnapshotState = fresh;
          return fresh;
        })
        .finally(() => {
          prRefreshPromise = null;
        });
      try {
        waitUntil(prRefreshPromise);
      } catch {
        // Continues in Node event loop locally
      }
    }
    return prSnapshotState;
  }

  // Try regional Vercel Runtime Cache before hitting GitHub API on new instance warm-up
  try {
    const cache = getCache();
    const cached = (await cache.get('pr-snapshot:v2')) as PrSnapshot | undefined;
    if (cached && Array.isArray(cached.inflightPrs)) {
      prSnapshotState = cached;
      return cached;
    }
  } catch {
    // Fallback to live fetch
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
  const tokens = raw
    .trim()
    .replace(/["'()*^:+-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, 5);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' AND ');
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

  const validating = sortedQueue.filter((i) => i.stage === 'validating').length;
  const moderatorItems = sortedQueue.filter((i) => i.stage === 'moderator');
  const moderatorUpdate = moderatorItems.filter((i) => i.lane !== 'newpkg').length;
  const moderatorNewPkg = moderatorItems.filter((i) => i.lane === 'newpkg').length;
  const publishing = sortedQueue.filter((i) => i.stage === 'publishing').length;
  const blocked = sortedQueue.filter((i) => i.stage === 'blocked').length;
  const totalOpen = sortedQueue.filter((i) => !i.mergedAt).length;

  const latestDay = snap.dailySeries[snap.dailySeries.length - 1];
  const nowMs = Date.now();
  const merged24hLocal = snap.recentMergedPrs.filter(
    (m) => nowMs - Date.parse(m.mergedAt) <= 86400_000
  ).length;
  const opened24hLocal = sortedQueue.filter(
    (i) => nowMs - Date.parse(i.createdAt) <= 86400_000
  ).length;

  const merged24h = Math.max(merged24hLocal, latestDay?.mergedCount ?? 0);
  const opened24h = Math.max(opened24hLocal + merged24hLocal, latestDay?.openedCount ?? 0);
  const netDelta24h = opened24h - merged24h;

  let weatherStatus: 'clear' | 'busy' | 'congested' = 'clear';
  if (moderatorItems.length > 500 || snap.p50UpdateMinutes > 720) {
    weatherStatus = 'congested';
  } else if (moderatorItems.length > 220 || netDelta24h > 40) {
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
      totalOpen,
      validating,
      moderator: moderatorItems.length,
      moderatorUpdate,
      moderatorNewPkg,
      publishing,
      blocked
    },
    velocity: {
      merged24h,
      opened24h,
      netDelta24h,
      closedUnmerged24h: snap.closedUnmerged24h,
      updateHourlyRate: snap.updateHourlyRate,
      newPkgDailyRate: snap.newPkgDailyRate,
      p50UpdateMinutes: snap.p50UpdateMinutes,
      p90UpdateMinutes: snap.p90UpdateMinutes,
      p50NewPkgMinutes: snap.p50NewPkgMinutes,
      p90NewPkgMinutes: snap.p90NewPkgMinutes,
      weatherStatus
    },
    dailySeries: snap.dailySeries,
    queueItems: sortedQueue.slice(0, 180)
  };
}

export async function searchUnified(
  rawQuery: string,
  limit = 16
): Promise<UnifiedSearchResponse> {
  const q = rawQuery.trim();
  if (!q) return { query: '', intent: 'package', packages: [], prs: [] };

  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat);

  const prNumMatch = q.match(/^#?(\d{4,7})$/);
  if (prNumMatch) {
    const numStr = prNumMatch[1];
    const prs = snap.inflightPrs
      .filter((p) => String(p.prNumber) === numStr || String(p.prNumber).startsWith(numStr))
      .slice(0, limit);
    return { query: q, intent: 'pr_number', packages: [], prs };
  }

  if (q.startsWith('@') && q.length > 1) {
    const handle = q.slice(1).toLowerCase();
    const prs = snap.inflightPrs
      .filter((p) => p.author.toLowerCase().startsWith(handle))
      .slice(0, limit);
    return { query: q, intent: 'author', packages: [], prs };
  }

  const ftsQuery = sanitizeFtsQuery(q);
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
               WHEN LOWER(p.id) LIKE LOWER(?) THEN 3
               ELSE 4
             END,
             bm25(packages_fts)
           LIMIT ?`
        )
        .all(ftsQuery, q, q, q, `${q}%`, limit) as unknown as DbPackageRow[])
    : [];

  const lowerQ = q.toLowerCase();
  const prs = snap.inflightPrs
    .filter(
      (p) =>
        p.packageId.toLowerCase().includes(lowerQ) ||
        p.title.toLowerCase().includes(lowerQ) ||
        p.author.toLowerCase().includes(lowerQ)
    )
    .slice(0, limit);

  const prByPkg = new Map<string, InflightPrItem>();
  for (const pr of snap.inflightPrs) {
    if (!prByPkg.has(pr.packageId)) {
      prByPkg.set(pr.packageId, pr);
    }
  }

  const packages: PackageSummary[] = pkgRows.map((r) =>
    mapPackageRow(r, prByPkg.get(r.id) ?? null)
  );

  const seenIds = new Set(packages.map((p) => p.id));
  for (const pr of prs) {
    if (!seenIds.has(pr.packageId) && !pr.publishedVersion && pr.packageId.includes('.')) {
      seenIds.add(pr.packageId);
      const parts = pr.packageId.split('.');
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
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: PackageSummary[]; total: number }> {
  const limit = Math.min(60, Math.max(6, opts.limit ?? 24));
  const offset = Math.max(0, opts.offset ?? 0);
  const mode = opts.mode ?? 'all';
  const category = opts.category && opts.category !== 'all' ? opts.category : null;
  const q = (opts.q ?? '').trim();

  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat);

  const prByPkg = new Map<string, InflightPrItem>();
  for (const pr of snap.inflightPrs) {
    if (!prByPkg.has(pr.packageId)) {
      prByPkg.set(pr.packageId, pr);
    }
  }

  if (mode === 'unlisted') {
    const unlisted: PackageSummary[] = [];
    const seen = new Set<string>();
    for (const pr of snap.inflightPrs) {
      if (pr.publishedVersion || !pr.packageId.includes('.') || seen.has(pr.packageId)) continue;
      seen.add(pr.packageId);
      const parts = pr.packageId.split('.');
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
      total: unlisted.length
    };
  }

  if (mode === 'inflight') {
    const inflightIds = Array.from(prByPkg.keys());
    if (inflightIds.length === 0) return { items: [], total: 0 };
    const placeholders = inflightIds.map(() => '?').join(',');
    const allMatched = cat.db
      .prepare(
        `SELECT * FROM packages
         WHERE id IN (${placeholders}) ${category ? 'AND category = ?' : ''}
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(...(category ? [...inflightIds, category] : inflightIds)) as unknown as DbPackageRow[];

    return {
      items: allMatched
        .slice(offset, offset + limit)
        .map((r) => mapPackageRow(r, prByPkg.get(r.id) ?? null)),
      total: allMatched.length
    };
  }

  if (q) {
    const unified = await searchUnified(q, limit);
    const filtered = category
      ? unified.packages.filter((p) => p.category === category)
      : unified.packages;
    return { items: filtered, total: filtered.length };
  }

  const rows = (category
    ? cat.db
        .prepare(
          `SELECT * FROM packages
           WHERE category = ?
           ORDER BY CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END, name COLLATE NOCASE ASC
           LIMIT ? OFFSET ?`
        )
        .all(category, limit, offset)
    : cat.db
        .prepare(
          `SELECT * FROM packages
           ORDER BY CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END, name COLLATE NOCASE ASC
           LIMIT ? OFFSET ?`
        )
        .all(limit, offset)) as unknown as DbPackageRow[];

  const cntRow = (category
    ? cat.db.prepare(`SELECT COUNT(*) AS cnt FROM packages WHERE category = ?`).get(category)
    : cat.db.prepare(`SELECT COUNT(*) AS cnt FROM packages`).get()) as { cnt: number };

  return {
    items: rows.map((r) => mapPackageRow(r, prByPkg.get(r.id) ?? null)),
    total: cntRow?.cnt ?? 0
  };
}

export async function getPackageDetail(
  packageId: string
): Promise<PackageDetailResponse | null> {
  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat);

  const pkgRow = cat.db
    .prepare(`SELECT * FROM packages WHERE LOWER(id) = LOWER(?)`)
    .get(packageId) as unknown as DbPackageRow | undefined;

  const lowerId = packageId.toLowerCase();
  const inflightPrs = snap.inflightPrs.filter((p) => p.packageId.toLowerCase() === lowerId);
  const recentMergedPrs = snap.recentMergedPrs
    .filter((m) => m.packageId.toLowerCase() === lowerId)
    .slice(0, 8);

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

  const manifest = pkgRow
    ? await fetchManifestMetadata(WINGET_REPO, pkgRow.id, pkgRow.latest_version)
    : null;

  return {
    package: pkgSummary,
    manifest,
    inflightPrs,
    recentMergedPrs
  };
}

export async function getPrDiagnosis(prNumber: number): Promise<PrEstimatorResponse | null> {
  const cat = await ensureCatalogReady();
  const snap = await ensurePrSnapshot(cat);

  let pr = snap.inflightPrs.find((p) => p.prNumber === prNumber) ?? null;

  if (!pr) {
    const merged = snap.recentMergedPrs.find((m) => m.prNumber === prNumber);
    if (!merged) return null;
    const pkgRow = cat.db
      .prepare(`SELECT * FROM packages WHERE id = ?`)
      .get(merged.packageId) as unknown as DbPackageRow | undefined;

    const alreadyInCdn =
      Boolean(pkgRow?.latest_version) &&
      Boolean(merged.targetVersion) &&
      pkgRow?.latest_version === merged.targetVersion;

    pr = {
      prNumber: merged.prNumber,
      title: merged.title,
      packageId: merged.packageId,
      packageName: pkgRow?.name ?? null,
      publishedVersion: pkgRow?.latest_version ?? null,
      targetVersion: merged.targetVersion,
      author: merged.author,
      stage: 'publishing',
      lane: merged.lane,
      queueRank: 0,
      laneTotal: 0,
      estimatedWaitMinutes: alreadyInCdn ? 0 : 12,
      labels: alreadyInCdn ? ['Merged', 'CDN-Synced'] : ['Merged', 'Pending-CDN-Refresh'],
      blockingReason: null,
      createdAt: merged.mergedAt,
      updatedAt: merged.mergedAt,
      mergedAt: merged.mergedAt,
      htmlUrl: merged.htmlUrl
    };
  }

  const pkgRow = cat.db
    .prepare(`SELECT * FROM packages WHERE id = ?`)
    .get(pr.packageId) as unknown as DbPackageRow | undefined;

  const velocityPerHour =
    pr.lane === 'newpkg'
      ? Number((snap.newPkgDailyRate / 24).toFixed(2))
      : snap.updateHourlyRate;

  let fixCommand: string | null = null;
  if (pr.stage === 'blocked') {
    if (pr.labels.some((l) => /Hash-Mismatch/i.test(l)) && pr.targetVersion) {
      fixCommand = `komac update ${pr.packageId} --version ${pr.targetVersion} --submit`;
    } else if (pr.labels.includes('Needs-CLA')) {
      fixCommand = `# 请前往 PR 评论区按 @microsoft-github-policy-service 指引签署 CLA`;
    } else {
      fixCommand = `gh pr checkout ${pr.prNumber} -R ${WINGET_REPO} && winget validate --manifest ./manifests/${pr.packageId.charAt(0).toLowerCase()}/${pr.packageId.split('.').join('/')}/${pr.targetVersion ?? ''}`;
    }
  }

  const manifestDir = `./manifests/${pr.packageId.charAt(0).toLowerCase()}/${pr.packageId.split('.').join('/')}${pr.targetVersion ? '/' + pr.targetVersion : ''}`;
  const localTestCommand = `gh pr checkout ${pr.prNumber} -R ${WINGET_REPO} && winget install --manifest "${manifestDir}"`;

  return {
    pr,
    package: pkgRow ? mapPackageRow(pkgRow, pr) : null,
    aheadInLane: pr.queueRank ? Math.max(0, pr.queueRank - 1) : 0,
    velocityPerHour,
    fixCommand,
    localTestCommand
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
    openSynced: snap.inflightPrs.length,
    mergedSynced: snap.recentMergedPrs.length,
    totalPackages: cat.totalPackages,
    syncedAt: snap.syncedAt
  };
}
