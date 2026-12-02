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
import { renderRobotsTxt, renderSeoHtml, renderSitemapXml } from './seo.js';
import { resolvePackageIcon } from './icon-service.js';

export const app = new Hono();

function safeMetric(name: string, value: number, attrs?: Record<string, string>): void {
  try {
    metric(name, value, attrs);
  } catch {
    // Ignore outside Vercel runtime
  }
}

async function verifyAdminKey(provided: string | undefined): Promise<boolean> {
  const expected = (process.env.SYNC_ADMIN_KEY ?? '').trim();
  if (!expected) return true;
  if (!provided) return false;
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
  return c.json({
    ok: true,
    service: 'winget-pulse',
    version: '2.0.0',
    runtime: `node-${process.versions.node}`,
    timestamp: new Date().toISOString()
  });
});

app.get('/api/overview', async (c) => {
  const t0 = performance.now();
  const overview = await getOverviewData();
  safeMetric('pulse.api.overview_ms', Math.round(performance.now() - t0), { outcome: 'ok' });
  c.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  return c.json(overview);
});

app.get('/api/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '16');
  const result = await searchUnified(q, Number.isFinite(limit) ? limit : 16);
  safeMetric('pulse.api.search', 1, { intent: result.intent });
  c.header('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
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
  c.header('Cache-Control', 'public, s-maxage=45, stale-while-revalidate=180');
  return c.json(result);
});

app.get('/api/packages/batch', async (c) => {
  const idsParam = c.req.query('ids') ?? '';
  const ids = idsParam
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const items = await getPackagesBatch(ids);
  c.header('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=600');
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
  c.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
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
  c.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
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
  c.header('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
  return c.json(diagnosis);
});

app.get('/api/author/:handle', async (c) => {
  const handle = c.req.param('handle');
  const profile = await getAuthorProfile(handle);
  safeMetric('pulse.api.author_profile', 1, { outcome: 'ok' });
  c.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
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
      'Cache-Control': 'public, max-age=120, s-maxage=300, stale-while-revalidate=600'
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
      'Cache-Control': 'public, max-age=120, s-maxage=300, stale-while-revalidate=600'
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
      'Cache-Control': 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600'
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
        'Cache-Control': 'public, max-age=1800, s-maxage=3600'
      }
    });
  }
  return new Response(Buffer.from(icon.bytes), {
    status: 200,
    headers: {
      'Content-Type': icon.contentType,
      'Cache-Control': 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400'
    }
  });
}

app.get('/api/icon/:raw', (c) => handlePackageIcon(c.req.param('raw')));
app.get('/icon/:raw', (c) => handlePackageIcon(c.req.param('raw')));

async function handleSitemap(): Promise<Response> {
  const xml = await renderSitemapXml();
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
    }
  });
}

app.get('/api/sitemap.xml', () => handleSitemap());
app.get('/sitemap.xml', () => handleSitemap());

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
  const { html, status } = await renderSeoHtml(route, reqUrl.searchParams);
  safeMetric('pulse.seo_render', 1, { route_prefix: route.split('/')[1] || 'home' });
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, s-maxage=120, stale-while-revalidate=600'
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
