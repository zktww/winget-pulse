import { Hono } from 'hono';
import { metric } from '@vercel/functions';
import {
  forceSyncAll,
  getAuthorProfile,
  getOverviewData,
  getPackageDetail,
  getPackageSummaryFast,
  getPackagesBatch,
  getPrDiagnosis,
  listCatalogPackages,
  queryQueuePage,
  searchUnified
} from './store.js';
import { renderPackageOgSvg, renderPrBadgeSvg, renderPrOgSvg } from './svg-cards.js';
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
const BADGE_CDN_CACHE = 'public, s-maxage=60, stale-while-revalidate=180';
const BADGE_BROWSER_CACHE = 'public, max-age=60, must-revalidate';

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

app.get('/api/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '16');
  const result = await searchUnified(q, Number.isFinite(limit) ? limit : 16);
  safeMetric('pulse.api.search', 1, { intent: result.intent });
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
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '24');
  const offset = Number(c.req.query('offset') ?? '0');

  const result = await listCatalogPackages({
    category,
    mode,
    q,
    limit: Number.isFinite(limit) ? limit : 24,
    offset: Number.isFinite(offset) ? offset : 0
  });
  const isRealtimeMode = mode === 'inflight' || mode === 'unlisted';
  c.header('CDN-Cache-Control', isRealtimeMode ? REALTIME_CDN_CACHE : CATALOG_CDN_CACHE);
  c.header('Cache-Control', isRealtimeMode ? REALTIME_BROWSER_CACHE : CATALOG_BROWSER_CACHE);
  return c.json(result);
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

async function handlePrBadge(rawParam: string): Promise<Response> {
  const clean = rawParam.replace(/\.svg$/i, '').replace(/^#/, '');
  const prNum = Number(clean);
  if (!Number.isInteger(prNum) || prNum <= 0) {
    return new Response(renderPrBadgeSvg(null, 0), {
      status: 400,
      headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' }
    });
  }
  const diag = await getPrDiagnosis(prNum);
  safeMetric('pulse.badge.pr', 1, { found: diag ? 'true' : 'false' });
  return new Response(renderPrBadgeSvg(diag?.pr ?? null, prNum), {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'CDN-Cache-Control': BADGE_CDN_CACHE,
      'Cache-Control': BADGE_BROWSER_CACHE
    }
  });
}

app.get('/api/badge/pr/:raw', (c) => handlePrBadge(c.req.param('raw')));
app.get('/badge/pr/:raw', (c) => handlePrBadge(c.req.param('raw')));

async function handlePrOg(rawParam: string): Promise<Response> {
  const clean = rawParam.replace(/\.svg$/i, '').replace(/^#/, '');
  const prNum = Number(clean);
  const diag = Number.isInteger(prNum) && prNum > 0 ? await getPrDiagnosis(prNum) : null;
  return new Response(renderPrOgSvg(diag, Number.isInteger(prNum) ? prNum : 0), {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'CDN-Cache-Control': BADGE_CDN_CACHE,
      'Cache-Control': BADGE_BROWSER_CACHE
    }
  });
}

app.get('/api/og/pr/:raw', (c) => handlePrOg(c.req.param('raw')));
app.get('/og/pr/:raw', (c) => handlePrOg(c.req.param('raw')));

async function handlePackageOg(rawParam: string): Promise<Response> {
  const pkgId = rawParam.replace(/\.svg$/i, '');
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

app.get('/api/og/p/:raw', (c) => handlePackageOg(c.req.param('raw')));
app.get('/og/p/:raw', (c) => handlePackageOg(c.req.param('raw')));

async function handlePackageIcon(rawParam: string): Promise<Response> {
  const pkgId = decodeURIComponent(rawParam);
  const icon = await resolvePackageIcon(pkgId);
  if (!icon) {
    return new Response(null, {
      status: 404,
      headers: {
        'CDN-Cache-Control': 'public, s-maxage=3600',
        'Cache-Control': 'public, max-age=1800'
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
    cleanRoute.startsWith('/p/') || cleanRoute === '/packages' || cleanRoute === '/pack';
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
  safeMetric('pulse.seo_render', 1, { route_prefix: route.split('/')[1] || 'home' });
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'CDN-Cache-Control': cdnCache,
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
