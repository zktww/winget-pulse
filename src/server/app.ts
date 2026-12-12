import { Hono } from 'hono';
import { metric } from '@vercel/functions';
import type { BadgeStyleOptions } from '../shared/types';
import {
  forceSyncAll,
  getAuthorProfile,
  getOverviewData,
  getPackageBadgeTarget,
  getPackageDetail,
  getPackagesBatch,
  getPackageSummaryFast,
  getPackageVersionManifest,
  getPackageVersions,
  getPrBadgeTarget,
  getPrDiagnosis,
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
  renderPackageShardSitemapXml,
  renderRobotsTxt,
  renderRouteMarkdown,
  renderSeoHtml,
  renderSitemapIndexXml
} from './seo.js';
import { resolvePackageIcon } from './icon-service.js';

export const app = new Hono();

const DISCOVERY_LINK_HEADER =
  '</llms.txt>; rel="describedby"; type="text/markdown", </openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json"';

// 3-Tier Global Edge Caching Profiles
const CATALOG_CDN_CACHE = 'public, s-maxage=1800, stale-while-revalidate=21600';
const CATALOG_BROWSER_CACHE = 'public, max-age=60, stale-while-revalidate=300';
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

async function verifyAdminKey(provided: string | undefined): Promise<boolean> {
  const expected = (process.env.SYNC_ADMIN_KEY ?? '').trim();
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
    version: '2.1.0',
    runtime: `node-${process.versions.node}`,
    timestamp: new Date().toISOString()
  });
});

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

app.get('/api/overview', async (c) => {
  const t0 = performance.now();
  const overview = await getOverviewData();
  safeMetric('pulse.api.overview_ms', Math.round(performance.now() - t0), { outcome: 'ok' });
  if (c.req.query('refresh') === '1') {
    c.header('Cache-Control', 'no-store');
  } else {
    c.header('CDN-Cache-Control', REALTIME_CDN_CACHE);
    c.header('Cache-Control', REALTIME_BROWSER_CACHE);
  }
  c.header('Link', DISCOVERY_LINK_HEADER);
  return c.json(overview);
});

const ALLOWED_UI_EVENTS = new Set([
  'search_query',
  'search_zero_result',
  'copy_install_cmd',
  'copy_badge_code',
  'copy_pack_oneliner',
  'download_installer',
  'switch_version',
  'load_preset_pack',
  'export_pack_file',
  'import_pack_file',
  'copy_maintainer_ci'
]);

app.post('/api/event', async (c) => {
  try {
    const body = (await c.req.json()) as { event?: string };
    const ev = (body?.event ?? '').trim();
    if (ALLOWED_UI_EVENTS.has(ev)) {
      safeMetric('pulse.ui_event', 1, { event: ev });
    }
  } catch {
    // Ignore malformed client beacons
  }
  return c.body(null, 204);
});

app.get('/api/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '16');
  const result = await searchUnified(q, Number.isFinite(limit) ? limit : 16);
  safeMetric('pulse.api.search', 1, { intent: result.intent });
  if (q.trim().length >= 2 && result.packages.length === 0 && result.prs.length === 0) {
    safeMetric('pulse.search_empty', 1, { intent: result.intent });
  }
  const isCatalogIntent = result.intent === 'package' && result.prs.length === 0;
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
  const idsParam = c.req.query('ids') ?? '';
  const ids = idsParam
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const items = await getPackagesBatch(ids);
  c.header('CDN-Cache-Control', CATALOG_CDN_CACHE);
  c.header('Cache-Control', CATALOG_BROWSER_CACHE);
  return c.json({ items });
});

app.get('/api/packages', async (c) => {
  const category = c.req.query('category') ?? 'all';
  const mode = c.req.query('mode') ?? 'all';
  const publisher = c.req.query('publisher') ?? '';
  const command = c.req.query('command') ?? '';
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '24');
  const offset = Number(c.req.query('offset') ?? '0');

  const result = await listCatalogPackages({
    category,
    mode,
    publisher,
    command,
    q,
    limit: Number.isFinite(limit) ? limit : 24,
    offset: Number.isFinite(offset) ? offset : 0
  });
  const isRealtimeMode = mode === 'inflight' || mode === 'unlisted';
  c.header('CDN-Cache-Control', isRealtimeMode ? REALTIME_CDN_CACHE : CATALOG_CDN_CACHE);
  c.header('Cache-Control', isRealtimeMode ? REALTIME_BROWSER_CACHE : CATALOG_BROWSER_CACHE);
  return c.json(result);
});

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
  const detail = await getPackageDetail(pkgId);
  if (!detail) {
    safeMetric('pulse.api.package_detail', 1, { outcome: 'not_found' });
    return c.json({ error: 'Package not found' }, 404);
  }
  safeMetric('pulse.api.package_detail', 1, { outcome: 'ok' });
  const hasInflight = detail.inflightPrs.length > 0;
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
  const diagnosis = await getPrDiagnosis(prNum);
  if (!diagnosis) {
    safeMetric('pulse.api.pr_detail', 1, { outcome: 'not_found' });
    return c.json({ error: 'PR not found in active or recent queue' }, 404);
  }
  safeMetric('pulse.api.pr_detail', 1, { outcome: 'ok', lane: diagnosis.pr.lane });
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
  const pr = await withDeadline(getPrBadgeTarget(prNum), BADGE_ORIGIN_DEADLINE_MS, null);
  const isHealthy = Boolean(pr && (pr.stage !== 'moderator' || pr.queueRank !== null));
  safeMetric('pulse.badge.pr', 1, {
    found: pr ? 'true' : 'false',
    healthy: isHealthy ? 'true' : 'false'
  });
  safeMetric('pulse.badge.pr.duration_ms', Math.round(performance.now() - startedAt));
  trackBadgeImpression({
    kind: 'pr',
    target:
      pr?.packageId && pr.packageId !== 'Unknown.PRTitle'
        ? `${pr.packageId} (#${prNum})`
        : `#${prNum}`,
    state: pr ? pr.stage : 'not_found',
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
  const pkgId = decodeURIComponent(rawParam).replace(/\.svg$/i, '').trim();
  if (!pkgId || pkgId.length > 128) {
    return new Response(renderPackageBadgeSvg(null, null, 'invalid', styleOpts), {
      status: 400,
      headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' }
    });
  }
  const startedAt = performance.now();
  const { pkg, inflightPr } = await withDeadline(
    getPackageBadgeTarget(pkgId),
    BADGE_ORIGIN_DEADLINE_MS,
    { pkg: null, inflightPr: null }
  );
  const state = pkg?.latestVersion ? 'published' : inflightPr ? 'inflight' : 'missing';
  const isHealthy = Boolean(
    pkg?.latestVersion ||
      (inflightPr && (inflightPr.stage !== 'moderator' || inflightPr.queueRank !== null))
  );
  safeMetric('pulse.badge.pkg', 1, { state, healthy: isHealthy ? 'true' : 'false' });
  safeMetric('pulse.badge.pkg.duration_ms', Math.round(performance.now() - startedAt));
  trackBadgeImpression({
    kind: 'pkg',
    target: pkg?.id ?? inflightPr?.packageId ?? pkgId,
    state,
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
  const diag = safeNum > 0 ? await getPrDiagnosis(safeNum) : null;

  if (wantsSvg) {
    return new Response(renderPrOgSvg(diag, safeNum), {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'CDN-Cache-Control': BADGE_CDN_CACHE,
        'Cache-Control': BADGE_BROWSER_CACHE
      }
    });
  }

  const pngBytes = await renderPrOgPng(diag, safeNum);
  safeMetric('pulse.og.pr_png', 1, { found: diag ? 'true' : 'false' });
  return new Response(Buffer.from(pngBytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'CDN-Cache-Control': 'public, s-maxage=120, stale-while-revalidate=600',
      'Cache-Control': 'public, max-age=120, stale-while-revalidate=600'
    }
  });
}

app.get('/api/og/pr/:raw', (c) => handlePrOg(c.req.param('raw')));
app.get('/og/pr/:raw', (c) => handlePrOg(c.req.param('raw')));

async function handlePackageOg(rawParam: string): Promise<Response> {
  const wantsSvg = /\.svg$/i.test(rawParam);
  const pkgId = decodeURIComponent(rawParam).replace(/\.(?:svg|png)$/i, '').trim();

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

  const { pkg, inflightPr } = await getPackageBadgeTarget(pkgId);
  const pngBytes = await renderPackageOgPng(pkg, inflightPr, pkgId);
  safeMetric('pulse.og.pkg_png', 1, { found: pkg || inflightPr ? 'true' : 'false' });
  return new Response(Buffer.from(pngBytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'CDN-Cache-Control': pkg?.latestVersion ? CATALOG_CDN_CACHE : REALTIME_CDN_CACHE,
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600'
    }
  });
}

app.get('/api/og/p/:raw', (c) => handlePackageOg(c.req.param('raw')));
app.get('/og/p/:raw', (c) => handlePackageOg(c.req.param('raw')));
app.get('/api/og/pkg/:raw', (c) => handlePackageOg(c.req.param('raw')));
app.get('/og/pkg/:raw', (c) => handlePackageOg(c.req.param('raw')));

async function handlePackOg(reqUrl: string): Promise<Response> {
  const u = new URL(reqUrl);
  const ids = (u.searchParams.get('ids') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => SAFE_WINGET_ID_RE.test(s) && s.includes('.'))
    .slice(0, 60);
  const title = (u.searchParams.get('title') ?? '').trim().slice(0, 48);
  const isUpgrade = u.searchParams.get('mode') === 'upgrade';
  const pngBytes = await renderPackOgPng({ title, ids, isUpgrade });
  safeMetric('pulse.og.pack_png', 1, { count: String(ids.length) });
  return new Response(Buffer.from(pngBytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'CDN-Cache-Control': CATALOG_CDN_CACHE,
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600'
    }
  });
}

app.get('/api/og/pack.png', (c) => handlePackOg(c.req.url));
app.get('/og/pack.png', (c) => handlePackOg(c.req.url));

const SAFE_WINGET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

function handlePackPs1(reqUrl: string): Response {
  const u = new URL(reqUrl);
  const rawIds = u.searchParams.get('ids') ?? '';
  const silent = u.searchParams.get('silent') !== '0';
  const validIds = Array.from(
    new Set(
      rawIds
        .split(',')
        .map((s) => s.trim())
        .filter((s) => SAFE_WINGET_ID_RE.test(s) && s.includes('.'))
    )
  ).slice(0, 100);

  if (validIds.length === 0) {
    return new Response(
      `# WinGet Pulse — No valid package IDs supplied.\r\n` +
        `# Usage: irm "https://winget.zktww.cn/pack.ps1?ids=Git.Git,Obsidian.Obsidian" | iex\r\n` +
        `Write-Host "[WinGet Pulse] No valid package IDs found in ?ids= parameter." -ForegroundColor Yellow\r\n`,
      {
        status: 400,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      }
    );
  }

  const isUpgrade = u.searchParams.get('mode') === 'upgrade';
  const verb = isUpgrade ? 'upgrade' : 'install';
  const verbLabel = isUpgrade ? 'Upgrading' : 'Installing';
  const safeTitle = (u.searchParams.get('title') ?? '')
    .replace(/[\r\n`$"'\\;|<>]/g, '')
    .trim()
    .slice(0, 48);

  const shareSp = new URLSearchParams({ ids: validIds.join(',') });
  if (safeTitle) shareSp.set('title', safeTitle);
  if (isUpgrade) shareSp.set('mode', 'upgrade');
  const shareUrl = `https://winget.zktww.cn/pack?${shareSp.toString()}`;
  const headerBanner = safeTitle
    ? `WinGet Pulse — ${safeTitle} (${validIds.length} packages · ${verb})`
    : `WinGet Pulse Batch ${isUpgrade ? 'Upgrade' : 'Setup'} (${validIds.length} packages)`;

  const flagStr = silent
    ? ' --silent --accept-package-agreements --accept-source-agreements'
    : ' --accept-package-agreements --accept-source-agreements';
  const arrayBody = validIds.map((id) => `  '${id}'`).join(",\r\n");

  const psScript =
    `# Generated by WinGet Pulse (${validIds.length} packages · ${verb})\r\n` +
    (safeTitle ? `# Pack: ${safeTitle}\r\n` : '') +
    `# View, edit, or share this pack: ${shareUrl}\r\n` +
    `$ErrorActionPreference = 'Continue'\r\n` +
    `$packBanner = '${headerBanner}'\r\n` +
    `$packages = @(\r\n${arrayBody}\r\n)\r\n` +
    `$total = $packages.Count\r\n` +
    `$idx = 0\r\n` +
    `Write-Host "====================================================" -ForegroundColor Cyan\r\n` +
    `Write-Host " $packBanner" -ForegroundColor Cyan\r\n` +
    `Write-Host " ${shareUrl}" -ForegroundColor DarkGray\r\n` +
    `Write-Host "====================================================" -ForegroundColor Cyan\r\n` +
    `foreach ($pkg in $packages) {\r\n` +
    `  $idx++\r\n` +
    `  Write-Host "\`n[$idx/$total] ${verbLabel} $pkg ..." -ForegroundColor Cyan\r\n` +
    `  winget ${verb} -e --id $pkg${flagStr}\r\n` +
    `}\r\n` +
    `Write-Host "\`n[WinGet Pulse] All $total package ${verb} tasks finished." -ForegroundColor Green\r\n`;

  safeMetric('pulse.pack_ps1', 1, { count: String(validIds.length), mode: verb });
  return new Response(psScript, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'CDN-Cache-Control': CATALOG_CDN_CACHE,
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600'
    }
  });
}

app.get('/api/pack.ps1', (c) => handlePackPs1(c.req.url));
app.get('/pack.ps1', (c) => handlePackPs1(c.req.url));

const EMPTY_1X1_GIF = Uint8Array.from(
  Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
);

async function handlePackageIcon(rawParam: string): Promise<Response> {
  const pkgId = decodeURIComponent(rawParam);
  const icon = await resolvePackageIcon(pkgId);
  if (!icon) {
    // Return 200 OK 1x1 transparent pixel instead of 404 so browsers & Lighthouse never log
    // "Failed to load resource: 404" console errors; AppAvatar detects naturalWidth <= 1 and keeps monogram.
    return new Response(EMPTY_1X1_GIF, {
      status: 200,
      headers: {
        'Content-Type': 'image/gif',
        'X-Icon-Status': 'fallback',
        'CDN-Cache-Control': 'public, s-maxage=21600, stale-while-revalidate=86400',
        'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400'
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

async function handleSitemapIndex(): Promise<Response> {
  const xml = await renderSitemapIndexXml();
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
    }
  });
}

app.get('/api/sitemap.xml', () => handleSitemapIndex());
app.get('/sitemap.xml', () => handleSitemapIndex());

async function handleSitemapShard(file: string): Promise<Response> {
  if (file === 'core.xml') {
    const xml = await renderCoreSitemapXml();
    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
      }
    });
  }

  const m = file.match(/^packages-(\d+)\.xml$/i);
  if (m) {
    const idx = Number(m[1]);
    const xml = await renderPackageShardSitemapXml(idx);
    if (xml) {
      return new Response(xml, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, s-maxage=7200, stale-while-revalidate=86400'
        }
      });
    }
  }

  return new Response('Sitemap shard not found', { status: 404 });
}

app.get('/api/sitemaps/:file', (c) => handleSitemapShard(c.req.param('file')));
app.get('/sitemaps/:file', (c) => handleSitemapShard(c.req.param('file')));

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

app.get('/api/robots.txt', () =>
  new Response(renderRobotsTxt(), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, s-maxage=86400'
    }
  })
);
app.get('/robots.txt', () =>
  new Response(renderRobotsTxt(), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, s-maxage=86400'
    }
  })
);

app.get('/api/seo', async (c) => {
  const reqUrl = new URL(c.req.url);
  const route = reqUrl.searchParams.get('__route') ?? '/';
  reqUrl.searchParams.delete('__route');

  const cleanRoute = route.replace(/\.md$/i, '');
  const isCatalogRoute =
    cleanRoute === '/' ||
    cleanRoute.startsWith('/p/') ||
    cleanRoute === '/packages' ||
    cleanRoute === '/pack';
  const cdnCache = isCatalogRoute ? CATALOG_CDN_CACHE : REALTIME_CDN_CACHE;

  const accept = c.req.header('accept') ?? '';
  const wantsMarkdown = /\.md$/i.test(route) || accept.includes('text/markdown');

  if (wantsMarkdown) {
    const md = await renderRouteMarkdown(route, reqUrl.searchParams);
    safeMetric('pulse.geo_markdown', 1, { route_prefix: route.split('/')[1] || 'home' });
    return new Response(md, {
      status: 200,
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'CDN-Cache-Control': cdnCache,
        'Cache-Control': 'public, max-age=0, must-revalidate',
        Vary: 'Accept',
        Link: DISCOVERY_LINK_HEADER
      }
    });
  }

  const { html, status } = await renderSeoHtml(route, reqUrl.searchParams);
  safeMetric('pulse.seo_render', 1, {
    route_prefix: route.split('/')[1] || 'home',
    status: String(status)
  });
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'CDN-Cache-Control':
        status === 404 ? 'public, s-maxage=120, stale-while-revalidate=600' : cdnCache,
      'Cache-Control': 'public, max-age=0, must-revalidate',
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
