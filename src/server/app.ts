import { indexNowRoutes } from './indexnow.js';
import { jobHealthRoutes } from './job-health.js';
import { renderUpdatesFeed } from './updates.js';
import { upstreamRoutes } from './upstream.js';
import { releaseFocus } from '../shared/release.js';
import { catalogCategory, isCatalogMode } from '../shared/catalog.js';
import { isReflectionBot } from '../shared/crawler.js';
import { normalizeUiEvent } from '../shared/events.js';
import { EXCLUDED_VISITOR_UA } from '../shared/analyticsPrivacy.js';
import { cacheGet, cacheSet } from './cache.js';
import { recordUsage, usageReport } from './usage.js';
import { UpstreamUnavailable } from './github/client.js';
import { packParams, readPackIds, PACK_LIMIT } from '../shared/packIds.js';
import { generatePackScript } from '../shared/packParser.js';
import { Hono } from 'hono';
import { metric } from '@vercel/functions';
import type { BadgeStyleOptions } from '../shared/types';
import {
  forceSyncAll,
  getAuthorProfile,
  getOverviewData,
  getRecentUpdates,
  getSitemapSnapshot,
  getPackageBadgeTarget,
  getPackageDetail,
  getCatalogBatch,
  getPackageSummaryFast,
  getPackageVersionManifest,
  getPackageVersions,
  getPrBadgeTarget,
  getPrDiagnosis,
  isCatalogRefreshPending,
  listCatalogPackages,
  queryQueuePage,
  searchUnified
} from './store.js';
import {
  renderPackageBadgeSvg,
  renderPackageOgSvg,
  renderPrBadgeSvg,
  renderPrOgSvg
} from './svg-cards.js';
import { renderPackageOgPng, renderPackOgPng, renderPrOgPng } from './og-png.js';
import { trackBadgeImpression } from './badge-telemetry.js';
import {
  renderApiCatalogJson,
  renderCoreSitemapXml,
  renderLlmsFullTxt,
  renderLlmsTxt,
  renderOpenApiJson,
  renderRobotsTxt,
  renderRouteMarkdown,
  renderSeoHtml,
  renderSitemapIndexXml
} from './seo.js';
import { resolvePackageIconWithStatus } from './icon-service.js';

export const app = new Hono();

// robots.txt remains readable. Stop declared bulk crawls before the catalog,
// live GitHub lookups, SSR and metrics. Never share a denial via public caches.
app.use('*', async (c, next) => {
  if (isReflectionBot(c.req.header('user-agent')) &&
      c.req.path !== '/robots.txt' && c.req.path !== '/api/robots.txt') {
    c.header('Cache-Control', 'private, no-store');
    c.header('CDN-Cache-Control', 'no-store');
    return c.body(null, c.req.path === '/api/event' ? 204 : 403);
  }
  await next();
});

const DISCOVERY_LINK_HEADER =
  '</llms.txt>; rel="describedby"; type="text/markdown", </openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json"';

// 3-Tier Global Edge Caching Profiles
const CATALOG_CDN_CACHE = 'public, s-maxage=1800, stale-while-revalidate=21600';
const CATALOG_BROWSER_CACHE = 'public, max-age=60, stale-while-revalidate=300';
const OG_PUBLISHED_CDN_CACHE =
  'public, s-maxage=86400, stale-while-revalidate=604800, stale-if-error=604800';
const REALTIME_CDN_CACHE = 'public, s-maxage=60, stale-while-revalidate=300';
const REALTIME_BROWSER_CACHE = 'public, max-age=15, stale-while-revalidate=60';
const BADGE_CDN_CACHE =
  'public, s-maxage=60, stale-while-revalidate=86400, stale-if-error=86400';
const BADGE_BROWSER_CACHE =
  'public, max-age=60, stale-while-revalidate=3600, stale-if-error=86400';
const BADGE_DEGRADED_CDN_CACHE = 'public, s-maxage=15, stale-while-revalidate=60';
const BADGE_DEGRADED_BROWSER_CACHE = 'public, max-age=15, stale-while-revalidate=60';
// Hard ceiling well below GitHub Camo's 4.0-second upstream socket timeout
const BADGE_ORIGIN_DEADLINE_MS = 2500;

function withDeadline<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

function computeWeakEtag(body: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `W/"${(hash >>> 0).toString(16)}-${body.length.toString(16)}"`;
}

function buildBadgeSvgResponse(svg: string, reqHeaders: Headers, isHealthy: boolean): Response {
  const etag = computeWeakEtag(svg);
  const headers: Record<string, string> = {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'CDN-Cache-Control': isHealthy ? BADGE_CDN_CACHE : BADGE_DEGRADED_CDN_CACHE,
    'Cache-Control': isHealthy ? BADGE_BROWSER_CACHE : BADGE_DEGRADED_BROWSER_CACHE,
    ETag: etag,
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin'
  };
  if (isHealthy && reqHeaders.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(svg, { status: 200, headers });
}

function safeMetric(name: string, value: number, attrs?: Record<string, string>): void {
  try {
    metric(name, value, attrs);
  } catch {
    // Ignore outside Vercel runtime
  }
}

async function verifyAdminKey(provided: string | undefined, expected = process.env.SYNC_ADMIN_KEY?.trim()): Promise<boolean> {
  if (!expected || !provided) return false;
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected))
  ]);
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

app.onError((err, c) => {
  if (err instanceof UpstreamUnavailable) {
    c.header('Cache-Control', 'no-store');
    c.header('CDN-Cache-Control', 'no-store');
    c.header('Retry-After', '60');
    if (c.req.path === '/api/seo') {
      return c.html('<main><h1>数据暂不可用 · Temporarily unavailable</h1><a href="">重试 / Retry</a></main>', 503);
    }
    return c.json({ status: 'unavailable', error: err.message }, 503);
  }
  safeMetric('pulse.api_error', 1, { path: c.req.path });
  console.error(
    JSON.stringify({
      message: 'unhandled api error',
      path: c.req.path,
      error: err instanceof Error ? err.message : String(err)
    })
  );
  return c.json({ error: 'Internal Server Error' }, 500);
});

app.get('/api/health', (c) => {
  c.header('Link', DISCOVERY_LINK_HEADER);
  return c.json({
    ok: true,
    service: 'winget-pulse',
    version: '3.4.3',
    runtime: `node-${process.versions.node}`,
    timestamp: new Date().toISOString()
  });
});

app.route('/api/health', jobHealthRoutes);

app.get('/api/config', (c) => {
  c.header('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  return c.json({
    gaMeasurementId: (
      process.env.GA_MEASUREMENT_ID ||
      process.env.VITE_GA_MEASUREMENT_ID ||
      ''
    ).trim()
  });
});

for (const path of ['/api/overview', '/api/v2/overview']) app.get(path, async (c) => {
  const t0 = performance.now();
  const forceRefresh = c.req.query('refresh') === '1';
  const overview = await getOverviewData(forceRefresh);
  safeMetric('pulse.api.overview_ms', Math.round(performance.now() - t0), { outcome: 'ok' });
  if (overview.status !== 'fresh' || forceRefresh || isCatalogRefreshPending()) {
    c.header('Cache-Control', 'no-store');
    c.header('CDN-Cache-Control', 'no-store');
  } else {
    c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
    c.header('Cache-Control', REALTIME_BROWSER_CACHE);
  }
  c.header('Link', DISCOVERY_LINK_HEADER);
  return c.json(overview);
});

for (const route of ['/api/updates', '/api/updates.atom', '/api/updates.rss', '/updates.atom', '/updates.rss']) {
  app.get(route, async c => {
    const data = await getRecentUpdates();
    c.header('Cache-Control', data.status === 'fresh' ? REALTIME_BROWSER_CACHE : 'no-store');
    if (data.status === 'fresh') c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
    if (route === '/api/updates') return c.json(data);
    const format = route.endsWith('.atom') ? 'atom' : 'rss';
    const feed = renderUpdatesFeed(data, process.env.SITE_ORIGIN || 'https://winget.zktww.cn', format);
    const tag = computeWeakEtag(feed);
    c.header('ETag', tag);
    c.header('Content-Type', `application/${format}+xml; charset=utf-8`);
    if (c.req.header('if-none-match') === tag) return c.body(null, 304);
    return c.body(feed);
  });
}

app.post('/api/event', async c => {
  // Only actions from the site itself. Never store the body or any free-text
  // fields, even if an older client includes extra properties.
  const site = c.req.header('sec-fetch-site');
  const length = Number(c.req.header('content-length') ?? 0);
  const origin = c.req.header('origin');
  const sameOrigin = (site || origin) && (!site || site === 'same-origin') &&
    (!origin || origin === new URL(c.req.url).origin);
  if (!sameOrigin ||
    (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') ||
    EXCLUDED_VISITOR_UA.test(c.req.header('user-agent') ?? '') || length > 1024 ||
    !/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return c.body(null, 204);
  try {
    const event = normalizeUiEvent(await c.req.json());
    if (event) {
      safeMetric('pulse.ui_event', 1, { ...event });
      recordUsage(event);
    }
  } catch { /* Ignore invalid beacons. */ }
  return c.body(null, 204);
});

app.get('/api/admin/usage', async c => {
  c.header('Cache-Control', 'private, no-store');
  c.header('CDN-Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex');
  const token = c.req.header('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  const key = process.env.PULSE_USAGE_KEY?.trim() || process.env.SYNC_ADMIN_KEY?.trim();
  if (!key || !await verifyAdminKey(token, key)) return c.json({ error: 'Unauthorized' }, 401);
  const raw = c.req.query('days') ?? '7';
  if (!/^(?:[1-9]|[12]\d|30)$/.test(raw)) return c.json({ error: 'Expected 1–30 days' }, 400);
  try {
    return c.json(await usageReport(Number(raw)));
  } catch {
    return c.json({ error: 'Usage data unavailable' }, 503);
  }
});

app.get('/api/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '16');
  const started = performance.now();
  const result = await searchUnified(q, Number.isFinite(limit) ? limit : 16,
    c.req.query('local') === '1', c.req.query('lang') === 'zh' ? 'zh' : 'en');
  safeMetric('pulse.api.search_ms', Math.round(performance.now() - started), {
    intent: result.intent, source: c.req.query('local') === '1' ? 'local' : 'combined'
  });
  safeMetric('pulse.api.search', 1, { intent: result.intent });
  if (q.trim().length >= 2 && result.packages.length === 0 && result.prs.length === 0) {
    safeMetric('pulse.search_empty', 1, { intent: result.intent });
  }
  const isCatalogIntent = result.intent === 'package' && result.prs.length === 0 && result.packages.length > 0;
  c.header('CDN-Cache-Control', isCatalogIntent ? CATALOG_CDN_CACHE : REALTIME_CDN_CACHE);
  c.header('Cache-Control', isCatalogIntent ? CATALOG_BROWSER_CACHE : REALTIME_BROWSER_CACHE);
  return c.json(result);
});

app.get('/api/queue', async (c) => {
  const filter = c.req.query('filter') ?? 'all';
  const sort = c.req.query('sort') ?? 'rank';
  const q = c.req.query('q') ?? '';
  const page = Number(c.req.query('page') ?? '1');
  const perPage = Number(c.req.query('perPage') ?? '20');

  const result = await queryQueuePage({
    filter,
    sort,
    q,
    page: Number.isFinite(page) ? page : 1,
    perPage: Number.isFinite(perPage) ? perPage : 20
  });
  safeMetric('pulse.api.queue', 1, { filter });
  c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
  c.header('Cache-Control', REALTIME_BROWSER_CACHE);
  return c.json(result);
});

app.get('/api/packages/batch', async (c) => {
  const { ids } = readPackIds(new URL(c.req.url).searchParams);
  if (ids.length > PACK_LIMIT) return c.json({ error: 'Split into batches of 100 or fewer' }, 400);
  const result = await getCatalogBatch(ids);
  c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
  c.header('Cache-Control', REALTIME_BROWSER_CACHE);
  return c.json(result);
});

app.get('/api/packages', async (c) => {
  const category = c.req.query('category') || 'all';
  const mode = c.req.query('mode') || 'all';
  const publisher = c.req.query('publisher') ?? '';
  const command = c.req.query('command') ?? '';
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') || '24');
  const offset = Number(c.req.query('offset') || '0');

  if ((category !== 'all' && !catalogCategory(category)) || !isCatalogMode(mode) ||
      !Number.isSafeInteger(limit) || limit <= 0 || !Number.isSafeInteger(offset) || offset < 0) {
    c.header('Cache-Control', 'no-store');
    c.header('CDN-Cache-Control', 'no-store');
    return c.json({ error: 'Invalid catalog filter or pagination' }, 400);
  }

  const { snapshotFresh, ...result } = await listCatalogPackages({
    locale: c.req.query('lang') === 'zh' ? 'zh' : 'en',
    category,
    mode,
    publisher,
    command,
    q,
    limit,
    offset
  });
  if (!snapshotFresh || isCatalogRefreshPending() || result.items.some(item => item.inflight?.stale)) {
    c.header('Cache-Control', 'no-store');
    c.header('CDN-Cache-Control', 'no-store');
    return c.json(result);
  }
  const isRealtimeMode = mode !== 'all' || result.items.some(item => item.inflight);
  c.header('CDN-Cache-Control', isRealtimeMode ? REALTIME_CDN_CACHE : CATALOG_CDN_CACHE);
  c.header('Cache-Control', isRealtimeMode ? REALTIME_BROWSER_CACHE : CATALOG_BROWSER_CACHE);
  return c.json(result);
});

app.route('/', indexNowRoutes);
app.route('/', upstreamRoutes);

app.get('/api/packages/:id/versions', async (c) => {
  const t0 = performance.now();
  const pkgId = c.req.param('id');
  const result = await getPackageVersions(pkgId);
  if (!result) {
    safeMetric('pulse.api.package_versions', 1, { outcome: 'not_found' });
    return c.json({ error: 'Package not found' }, 404);
  }
  safeMetric('pulse.api.package_versions', 1, { outcome: 'ok' });
  safeMetric('pulse.api.package_versions_ms', Math.round(performance.now() - t0));
  c.header('CDN-Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=86400');
  c.header('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
  return c.json(result);
});

app.get('/api/packages/:id/manifest', async (c) => {
  const pkgId = c.req.param('id');
  const version = (c.req.query('version') ?? '').trim();
  if (!version) {
    return c.json({ error: 'Missing ?version= parameter' }, 400);
  }
  const manifest = await getPackageVersionManifest(pkgId, version);
  if (!manifest) {
    safeMetric('pulse.api.package_version_manifest', 1, { outcome: 'not_found' });
    return c.json({ error: 'Manifest version not found' }, 404);
  }
  safeMetric('pulse.api.package_version_manifest', 1, { outcome: 'ok' });
  c.header('CDN-Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
  c.header('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
  return c.json({ packageId: pkgId, version, manifest });
});

app.get('/api/packages/:id', async (c) => {
  const pkgId = c.req.param('id');
  if (c.req.query('summary') === '1') {
    const pkg = await getPackageSummaryFast(pkgId);
    c.header('Cache-Control', pkg ? CATALOG_BROWSER_CACHE : 'no-store');
    if (!pkg) return c.body(null, 204);
    return c.json({ package: pkg, manifest: null, inflightPrs: [], recentMergedPrs: [], relatedPackages: [] });
  }
  const { pr } = releaseFocus(new URL(c.req.url).searchParams);
  const detail = await getPackageDetail(pkgId, pr);
  if (!detail) {
    safeMetric('pulse.api.package_detail', 1, { outcome: 'not_found' });
    return c.json({ error: 'Package not found' }, 404);
  }
  safeMetric('pulse.api.package_detail', 1, { outcome: 'ok' });
  const hasInflight = Boolean(pr || !detail.package.latestVersion || detail.inflightPrs.length ||
    detail.recentMergedPrs.some(item => Date.now() - Date.parse(item.mergedAt) < 3600_000));
  c.header('CDN-Cache-Control', hasInflight ? REALTIME_CDN_CACHE : CATALOG_CDN_CACHE);
  c.header('Cache-Control', hasInflight ? REALTIME_BROWSER_CACHE : CATALOG_BROWSER_CACHE);
  return c.json(detail);
});

app.get('/api/prs/batch', async (c) => {
  const rawNums = (c.req.query('nums') ?? '')
    .split(',')
    .map((s) => Number(s.trim().replace(/^#/, '')))
    .filter((n) => Number.isInteger(n) && n > 0);
  const uniqueNums = Array.from(new Set(rawNums)).slice(0, 12);
  if (uniqueNums.length === 0) {
    return c.json({ items: [] });
  }
  const resolved = await Promise.all(
    uniqueNums.map((num) => withDeadline(getPrBadgeTarget(num), BADGE_ORIGIN_DEADLINE_MS, null))
  );
  const items = resolved.filter((item): item is NonNullable<typeof item> => item !== null);
  safeMetric('pulse.api.pr_batch', 1, { count: String(items.length) });
  c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
  c.header('Cache-Control', REALTIME_BROWSER_CACHE);
  return c.json({ items });
});

app.get('/api/prs/:num', async (c) => {
  const raw = c.req.param('num').replace(/^#/, '');
  const prNum = Number(raw);
  if (!Number.isInteger(prNum) || prNum <= 0) {
    return c.json({ error: 'Invalid PR number' }, 400);
  }
  const diagnosis = await getPrDiagnosis(prNum, c.req.query('eta') === 'refresh' ? 5200 : 800);
  if (!diagnosis) {
    safeMetric('pulse.api.pr_detail', 1, { outcome: 'not_found' });
    return c.json({ error: 'PR not found in active or recent queue' }, 404);
  }
  safeMetric('pulse.api.pr_detail', 1, { outcome: 'ok', lane: diagnosis.pr.lane });
  if (diagnosis.pr.stale || diagnosis.etaPending || diagnosis.newPackageEta?.reason === 'stale') {
    c.header('Cache-Control', 'no-store');
    return c.json(diagnosis);
  }
  c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
  c.header('Cache-Control', REALTIME_BROWSER_CACHE);
  return c.json(diagnosis);
});

app.get('/api/author/:handle', async (c) => {
  const handle = c.req.param('handle');
  const profile = await getAuthorProfile(handle);
  safeMetric('pulse.api.author_profile', 1, { outcome: 'ok' });
  c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
  c.header('Cache-Control', REALTIME_BROWSER_CACHE);
  return c.json(profile);
});

function extractBadgeStyleQuery(reqUrl: string): BadgeStyleOptions {
  try {
    const u = new URL(reqUrl, 'https://winget.zktww.cn');
    const rawStyle = u.searchParams.get('style')?.trim().toLowerCase();
    const style = rawStyle === 'flat-square' ? 'flat-square' : 'flat';
    const label = u.searchParams.get('label')?.trim() || undefined;
    const color = u.searchParams.get('color')?.trim() || undefined;
    return { style, label, color };
  } catch {
    return {};
  }
}

function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function handlePrBadge(
  rawParam: string,
  reqHeaders: Headers,
  reqUrl: string
): Promise<Response> {
  const styleOpts = extractBadgeStyleQuery(reqUrl);
  const clean = rawParam.replace(/\.svg$/i, '').replace(/^#/, '');
  const prNum = Number(clean);
  if (!Number.isInteger(prNum) || prNum <= 0) {
    return new Response(renderPrBadgeSvg(null, 0, styleOpts), {
      status: 400,
      headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' }
    });
  }
  const startedAt = performance.now();
  const pr = await withDeadline(
    getPrBadgeTarget(prNum, { fastBudget: true }),
    BADGE_ORIGIN_DEADLINE_MS,
    null
  );
  const isHealthy = Boolean(pr && !pr.stale && (pr.stage !== 'moderator' || pr.queueRank !== null));
  safeMetric('pulse.badge.pr', 1, {
    found: pr ? 'true' : 'false',
    healthy: isHealthy ? 'true' : 'false'
  });
  safeMetric('pulse.badge.pr.duration_ms', Math.round(performance.now() - startedAt));
  trackBadgeImpression({
    kind: 'pr', target: pr ? String(pr.prNumber) : undefined,
    requestHeaders: reqHeaders
  });
  return buildBadgeSvgResponse(renderPrBadgeSvg(pr, prNum, styleOpts), reqHeaders, isHealthy);
}

app.get('/api/badge/pr/:raw', (c) =>
  handlePrBadge(c.req.param('raw'), c.req.raw.headers, c.req.url)
);
app.get('/badge/pr/:raw', (c) => handlePrBadge(c.req.param('raw'), c.req.raw.headers, c.req.url));

async function handlePackageBadge(
  rawParam: string,
  reqHeaders: Headers,
  reqUrl: string
): Promise<Response> {
  const styleOpts = extractBadgeStyleQuery(reqUrl);
  const pkgId = safeDecodeParam(rawParam).replace(/\.svg$/i, '').trim();
  if (!pkgId || pkgId.length > 128) {
    return new Response(renderPackageBadgeSvg(null, null, 'invalid', styleOpts), {
      status: 400,
      headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' }
    });
  }
  const startedAt = performance.now();
  const { pkg, inflightPr } = await withDeadline(
    getPackageBadgeTarget(pkgId, undefined, 2200),
    BADGE_ORIGIN_DEADLINE_MS,
    { pkg: null, inflightPr: null }
  );
  const state = pkg?.latestVersion ? 'published' : inflightPr ? 'inflight' : 'missing';
  const isHealthy = Boolean(
    pkg?.latestVersion ||
      (inflightPr && !inflightPr.stale && (inflightPr.stage !== 'moderator' || inflightPr.queueRank !== null))
  );
  safeMetric('pulse.badge.pkg', 1, { state, healthy: isHealthy ? 'true' : 'false' });
  safeMetric('pulse.badge.pkg.duration_ms', Math.round(performance.now() - startedAt));
  trackBadgeImpression({
    kind: 'pkg', target: pkg?.id || inflightPr?.packageId,
    requestHeaders: reqHeaders
  });
  return buildBadgeSvgResponse(
    renderPackageBadgeSvg(pkg, inflightPr, pkgId, styleOpts),
    reqHeaders,
    isHealthy
  );
}

app.get('/api/badge/pkg/:raw', (c) =>
  handlePackageBadge(c.req.param('raw'), c.req.raw.headers, c.req.url)
);
app.get('/badge/pkg/:raw', (c) =>
  handlePackageBadge(c.req.param('raw'), c.req.raw.headers, c.req.url)
);
app.get('/api/badge/p/:raw', (c) =>
  handlePackageBadge(c.req.param('raw'), c.req.raw.headers, c.req.url)
);
app.get('/badge/p/:raw', (c) =>
  handlePackageBadge(c.req.param('raw'), c.req.raw.headers, c.req.url)
);

async function handlePrOg(rawParam: string): Promise<Response> {
  const wantsSvg = /\.svg$/i.test(rawParam);
  const clean = rawParam.replace(/\.(?:svg|png)$/i, '').replace(/^#/, '');
  const prNum = Number(clean);
  const safeNum = Number.isInteger(prNum) && prNum > 0 ? prNum : 0;
  const diag = safeNum > 0 ? await withDeadline(getPrDiagnosis(safeNum, 500), 2200, null) : null;

  if (wantsSvg) {
    return new Response(renderPrOgSvg(diag, safeNum), {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'CDN-Cache-Control': diag?.etaPending ? 'no-store' : BADGE_CDN_CACHE,
        'Cache-Control': diag?.etaPending ? 'no-store' : BADGE_BROWSER_CACHE
      }
    });
  }

  const pngBytes = await renderPrOgPng(diag, safeNum);
  safeMetric('pulse.og.pr_png', 1, { found: diag ? 'true' : 'false' });
  return new Response(Buffer.from(pngBytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'CDN-Cache-Control': diag?.etaPending ? 'no-store' : 'public, s-maxage=120, stale-while-revalidate=600',
      'Cache-Control': diag?.etaPending ? 'no-store' : 'public, max-age=120, stale-while-revalidate=600'
    }
  });
}

app.get('/api/og/pr/:raw', (c) => handlePrOg(c.req.param('raw')));
app.get('/og/pr/:raw', (c) => handlePrOg(c.req.param('raw')));

async function handlePackageOg(rawParam: string, ifNoneMatch?: string): Promise<Response> {
  const wantsSvg = /\.svg$/i.test(rawParam);
  const pkgId = safeDecodeParam(rawParam).replace(/\.(?:svg|png)$/i, '').trim();

  if (wantsSvg) {
    const pkg = await getPackageSummaryFast(pkgId);
    return new Response(renderPackageOgSvg(pkg, pkgId), {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'CDN-Cache-Control': CATALOG_CDN_CACHE,
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600'
      }
    });
  }

  const { pkg, inflightPr } = await withDeadline(
    getPackageBadgeTarget(pkgId),
    2000,
    { pkg: null, inflightPr: null }
  );
  const publishedKey = pkg?.latestVersion ? `og-pkg-png:v1:${pkg.id}:${pkg.latestVersion}` : null;
  const etag = publishedKey ? computeWeakEtag(publishedKey) : undefined;
  const headers: Record<string, string> = {
    'Content-Type': 'image/png',
    'CDN-Cache-Control': pkg?.latestVersion ? OG_PUBLISHED_CDN_CACHE : REALTIME_CDN_CACHE,
    'Cache-Control': pkg?.latestVersion
      ? 'public, max-age=3600, stale-while-revalidate=86400'
      : 'public, max-age=300, stale-while-revalidate=3600'
  };
  if (etag) {
    headers.ETag = etag;
    if (ifNoneMatch === etag) {
      return new Response(null, { status: 304, headers });
    }
  }
  if (publishedKey) {
    const cachedBase64 = await cacheGet<string>(publishedKey);
    if (cachedBase64) {
      safeMetric('pulse.og.pkg_png', 1, { found: 'true', cache: 'hit' });
      return new Response(Buffer.from(cachedBase64, 'base64'), { status: 200, headers });
    }
  }
  const pngBytes = await renderPackageOgPng(pkg, inflightPr, pkgId);
  const pngBuf = Buffer.from(pngBytes);
  if (publishedKey) {
    void cacheSet(publishedKey, pngBuf.toString('base64'), 86_400);
  }
  safeMetric('pulse.og.pkg_png', 1, { found: pkg || inflightPr ? 'true' : 'false', cache: 'miss' });
  return new Response(pngBuf, { status: 200, headers });
}

app.get('/api/og/p/:raw', (c) => handlePackageOg(c.req.param('raw'), c.req.header('if-none-match')));
app.get('/og/p/:raw', (c) => handlePackageOg(c.req.param('raw'), c.req.header('if-none-match')));
app.get('/api/og/pkg/:raw', (c) => handlePackageOg(c.req.param('raw'), c.req.header('if-none-match')));
app.get('/og/pkg/:raw', (c) => handlePackageOg(c.req.param('raw'), c.req.header('if-none-match')));

async function handlePackOg(reqUrl: string): Promise<Response> {
  const u = new URL(reqUrl);
  const { ids } = readPackIds(u.searchParams);
  const title = (u.searchParams.get('title') ?? '').trim().slice(0, 48);
  const isUpgrade = u.searchParams.get('mode') === 'upgrade';
  const pngBytes = await renderPackOgPng({ title, ids, isUpgrade });
  safeMetric('pulse.og.pack_png', 1, { count: String(ids.length) });
  return new Response(Buffer.from(pngBytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'CDN-Cache-Control': OG_PUBLISHED_CDN_CACHE,
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400'
    }
  });
}

app.get('/api/og/pack.png', (c) => handlePackOg(c.req.url));
app.get('/og/pack.png', (c) => handlePackOg(c.req.url));

function handlePackPs1(reqUrl: string): Response {
  const params = new URL(reqUrl).searchParams;
  const { ids, rejected } = readPackIds(params);
  if (!ids.length || ids.length > PACK_LIMIT) {
    return new Response('Expected 1–100 valid package IDs.', { status: 400 });
  }
  const actionMode = params.get('mode') === 'upgrade' ? 'upgrade' : 'install';
  const title = (params.get('title') ?? '').replace(/[\r\n`$"'\\;|<>]/g, '').trim().slice(0, 48);
  const share = packParams(ids);
  if (title) share.set('title', title);
  if (actionMode === 'upgrade') share.set('mode', actionMode);
  const { code } = generatePackScript(ids, 'ps1', params.get('silent') !== '0',
    `https://winget.zktww.cn/pack?${share}`, { actionMode, packTitle: title });
  safeMetric('pulse.pack_ps1', 1, { count: String(ids.length), mode: actionMode });
  const notice = rejected ? `Write-Warning "Skipped ${rejected} invalid IDs"\n` : '';
  return new Response(notice + code, { headers: {
    'Content-Type': 'text/plain; charset=utf-8',
    'CDN-Cache-Control': CATALOG_CDN_CACHE,
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600'
  } });
}

app.get('/api/pack.ps1', (c) => handlePackPs1(c.req.url));
app.get('/pack.ps1', (c) => handlePackPs1(c.req.url));

const EMPTY_1X1_GIF = Uint8Array.from(
  Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
);

async function handlePackageIcon(rawParam: string): Promise<Response> {
  const pkgId = safeDecodeParam(rawParam);
  const { icon, pendingCatalog } = await resolvePackageIconWithStatus(pkgId);
  if (!icon) {
    // Return 200 OK 1x1 transparent pixel instead of 404 so browsers & Lighthouse never log
    // "Failed to load resource: 404" console errors; AppAvatar detects naturalWidth <= 1 and keeps monogram.
    // Newly merged / pending packages use a short 5-minute TTL so Cloudflare never caches a fallback for 6h across a source2.msix refresh.
    const cdnControl = pendingCatalog
      ? 'public, s-maxage=300, stale-while-revalidate=600'
      : 'public, s-maxage=21600, stale-while-revalidate=86400';
    const browserControl = pendingCatalog
      ? 'public, max-age=300, stale-while-revalidate=600'
      : 'public, max-age=3600, stale-while-revalidate=86400';
    return new Response(EMPTY_1X1_GIF, {
      status: 200,
      headers: {
        'Content-Type': 'image/gif',
        'X-Icon-Status': 'fallback',
        'CDN-Cache-Control': cdnControl,
        'Cache-Control': browserControl
      }
    });
  }
  return new Response(Buffer.from(icon.bytes), {
    status: 200,
    headers: {
      'Content-Type': icon.contentType,
      'CDN-Cache-Control': 'public, s-maxage=2592000, stale-while-revalidate=86400',
      'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400'
    }
  });
}

app.get('/api/icon/:raw', (c) => handlePackageIcon(c.req.param('raw')));
app.get('/icon/:raw', (c) => handlePackageIcon(c.req.param('raw')));

// ============ SITEMAPS, ROBOTS & GEO DISCOVERY ============

// Production serves the two small, fixed XML files directly from dist. These
// routes also support the development server and /api/... compatibility URLs.
async function sitemapResponse(file: string, ifNoneMatch?: string, bypassCache = false) {
  const isText = file === 'sitemap.txt';
  const headers = new Headers({
    'Content-Type': (isText ? 'text/plain' : 'application/xml') + '; charset=utf-8',
    'Cache-Control': bypassCache ? 'no-store' : 'public, max-age=60',
    'CDN-Cache-Control': bypassCache ? 'no-store' : 'public, s-maxage=900, stale-while-revalidate=300'
  });
  let body: string;
  if (file === 'sitemap.xml' || file === 'core.xml') {
    body = file === 'core.xml' ? renderCoreSitemapXml() : renderSitemapIndexXml();
  } else {
    if (!isText && !/^packages(?:-[1-4])?\.xml$/.test(file)) {
      return new Response('Sitemap not found', { status: 404 });
    }
    const snapshot = await getSitemapSnapshot();
    body = snapshot.render(file)!;
    headers.set('X-Pulse-Catalog', snapshot.version);
    headers.set('X-Pulse-Packages', String(snapshot.count));
  }
  const etag = computeWeakEtag(body);
  headers.set('ETag', etag);
  if (ifNoneMatch === etag) return new Response(null, { status: 304, headers });
  return new Response(body, { headers });
}

for (const prefix of ['', '/api']) {
  for (const file of ['sitemap.txt', 'sitemap.xml']) {
    app.get(`${prefix}/${file}`, c =>
      sitemapResponse(file, c.req.header('if-none-match'), Boolean(c.req.query('audit'))));
  }
  app.get(`${prefix}/sitemaps/:file`, c => {
    const file = c.req.param('file');
    if (file === 'sitemap.txt' || file === 'sitemap.xml') return c.notFound();
    return sitemapResponse(file, c.req.header('if-none-match'), Boolean(c.req.query('audit')));
  });
}

async function handleLlmsTxt(full: boolean): Promise<Response> {
  const md = full ? await renderLlmsFullTxt() : await renderLlmsTxt();
  return new Response(md, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=1800',
      Link: DISCOVERY_LINK_HEADER
    }
  });
}

app.get('/api/llms.txt', () => handleLlmsTxt(false));
app.get('/llms.txt', () => handleLlmsTxt(false));
app.get('/api/llms-full.txt', () => handleLlmsTxt(true));
app.get('/llms-full.txt', () => handleLlmsTxt(true));

app.get('/api/openapi.json', () =>
  Response.json(renderOpenApiJson(), {
    headers: {
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
    }
  })
);
app.get('/openapi.json', () =>
  Response.json(renderOpenApiJson(), {
    headers: {
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
    }
  })
);

app.get('/api/well-known/api-catalog', () =>
  new Response(JSON.stringify(renderApiCatalogJson()), {
    status: 200,
    headers: {
      'Content-Type': 'application/linkset+json; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600'
    }
  })
);
app.get('/.well-known/api-catalog', () =>
  new Response(JSON.stringify(renderApiCatalogJson()), {
    status: 200,
    headers: {
      'Content-Type': 'application/linkset+json; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600'
    }
  })
);

for (const route of ['/robots.txt', '/api/robots.txt']) app.get(route, c => {
  c.header('Cache-Control', 'public, max-age=300');
  c.header('CDN-Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=600');
  return c.text(renderRobotsTxt());
});

app.get('/api/seo', async (c) => {
  const reqUrl = new URL(c.req.url);
  const route = reqUrl.searchParams.get('__route') ?? '/';
  reqUrl.searchParams.delete('__route');

  const cleanRoute = route.replace(/\.md$/i, '');
  const isCatalogRoute =
    cleanRoute === '/' ||
    cleanRoute.startsWith('/p/') ||
    cleanRoute === '/packages' ||
    cleanRoute === '/guides' || cleanRoute.startsWith('/guides/') ||
    cleanRoute === '/pack';
  const cdnCache = isCatalogRoute && !reqUrl.searchParams.has('pr') && !reqUrl.searchParams.has('target')
    ? CATALOG_CDN_CACHE : REALTIME_CDN_CACHE;

  const accept = c.req.header('accept') ?? '';
  const wantsMarkdown = /\.md$/i.test(route) || accept.includes('text/markdown');

  if (wantsMarkdown) {
    const { markdown, noStore } = await renderRouteMarkdown(route, reqUrl.searchParams);
    safeMetric('pulse.geo_markdown', 1, { route_prefix: route.split('/')[1] || 'home' });
    return new Response(markdown, {
      status: 200,
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'CDN-Cache-Control': noStore ? 'no-store' : cdnCache,
        'Cache-Control': noStore ? 'no-store' : 'public, max-age=0, must-revalidate',
        Vary: 'Accept',
        Link: DISCOVERY_LINK_HEADER
      }
    });
  }

  const { html, status, noStore } = await renderSeoHtml(route, reqUrl.searchParams);
  safeMetric('pulse.seo_render', 1, {
    route_prefix: route.split('/')[1] || 'home',
    status: String(status)
  });
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'CDN-Cache-Control': noStore ? 'no-store'
        : status === 404 ? 'public, s-maxage=120, stale-while-revalidate=600' : cdnCache,
      'Cache-Control': noStore ? 'no-store' : 'public, max-age=0, must-revalidate',
      Vary: 'Accept',
      Link: DISCOVERY_LINK_HEADER
    }
  });
});

app.post('/api/sync', async (c) => {
  const authHeader =
    c.req.header('x-sync-key') ?? c.req.header('authorization')?.replace(/^Bearer\s+/i, '');
  const authorized = await verifyAdminKey(authHeader);
  if (!authorized) {
    return c.json({ error: 'Unauthorized sync request' }, 401);
  }
  const stats = await forceSyncAll();
  return c.json({ ok: true, ...stats });
});
