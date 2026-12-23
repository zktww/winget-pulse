import { Hono } from 'hono';
import {
  compareUpstream, upstreamSource, upstreamVersion, type UpstreamResponse, type UpstreamRelease
} from '../shared/upstream.js';
import { cacheGet, cacheSet } from './cache.js';
import { githubFetch, githubTimeout } from './github/client.js';
import { trackBadgeImpression } from './badge-telemetry.js';
import { getCatalogBatch } from './store.js';
import { renderFlatBadgeSvg } from './svg-cards.js';

type Source = UpstreamResponse['source'];
const FRESH_SECONDS = 15 * 60;
const BACKUP_SECONDS = 24 * 60 * 60;
const pending = new Map<string, Promise<UpstreamResponse | null>>();

async function latestRelease(source: Source): Promise<UpstreamRelease | null> {
  try {
    // Public, allowlisted repositories only. Never forward credentials or follow redirects.
    const response = await githubFetch(`https://api.github.com/repos/${source.repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WinGet-Pulse (+https://winget.zktww.cn)' },
      redirect: 'error',
      signal: AbortSignal.timeout(githubTimeout(2000))
    });
    if (!response.ok) return null;
    const data = await response.json() as Record<string, unknown>;
    const tag = data.tag_name;
    const publishedAt = data.published_at;
    if (data.draft !== false || data.prerelease !== false ||
        typeof tag !== 'string' || !/^[a-z0-9][a-z0-9._+-]{0,79}$/i.test(tag) ||
        data.html_url !== `${source.url}/tag/${tag}` ||
        typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) return null;
    return {
      tag, version: upstreamVersion(source.id, tag),
      publishedAt: new Date(publishedAt).toISOString(), checkedAt: new Date().toISOString()
    };
  } catch {
    return null;
  }
}

async function readRelease(source: Source) {
  const key = `upstream:v1:${source.id}`;
  let release = await cacheGet<UpstreamRelease>(key);
  const age = () => release ? (Date.now() - Date.parse(release.checkedAt)) / 1000 : Infinity;
  if (age() < FRESH_SECONDS) return { release, stale: false };
  if (!await cacheGet<boolean>(key + ':backoff')) {
    const fresh = await latestRelease(source);
    if (fresh) {
      await cacheSet(key, fresh, BACKUP_SECONDS);
      return { release: fresh, stale: false };
    }
    await cacheSet(key + ':backoff', true, 60);
  }
  // A failed lookup must never extend the age of the last successful observation.
  if (!(age() < BACKUP_SECONDS)) release = null;
  return { release, stale: true };
}

async function readComparison(source: Source): Promise<UpstreamResponse | null> {
  const { release, stale } = await readRelease(source);
  if (!release) return null;
  const { items, catalogUpdatedAt } = await getCatalogBatch([source.id]);
  const catalogVersion = items[0]?.latestVersion ?? null;
  const comparison = stale ? 'unknown' : compareUpstream(release.version, catalogVersion);
  return { source, release, stale, catalogVersion, catalogUpdatedAt, comparison };
}

// Requests for the page and its badge can arrive together. Only mapped IDs reach this map.
function comparisonFor(source: Source) {
  const existing = pending.get(source.id);
  if (existing) return existing;
  const request = readComparison(source).catch(() => null).finally(() => pending.delete(source.id));
  pending.set(source.id, request);
  return request;
}

export const upstreamRoutes = new Hono();

upstreamRoutes.get('/api/packages/:id/upstream', async c => {
  const source = upstreamSource(c.req.param('id'));
  c.header('Cache-Control', 'no-store');
  if (!source) return c.json({ error: 'unsupported_package' }, 404);
  const result = await comparisonFor(source);
  if (!result) return c.json({ error: 'upstream_unavailable' }, 503);
  if (!result.stale) c.header('Cache-Control', 'public, max-age=60, s-maxage=60');
  return c.json(result);
});

for (const path of ['/badge/compare/:raw', '/api/badge/compare/:raw'] as const) {
  upstreamRoutes.get(path, async c => {
    const source = upstreamSource(c.req.param('raw').replace(/\.svg$/i, ''));
    c.header('Cache-Control', 'no-store');
    if (!source) return c.notFound();
    trackBadgeImpression({ kind: 'compare', target: source.id, requestHeaders: c.req.raw.headers });
    const result = await comparisonFor(source);
    const status = result?.comparison;
    const rightText = !result ? 'unavailable' : result.stale ? 'stale'
      : status === 'match' ? `${result.catalogVersion} in sync`
      : status === 'upstream-newer' ? `${result.catalogVersion} / upstream ${result.release.version}`
      : status === 'catalog-newer' ? `${result.catalogVersion} / catalog ahead`
      : 'unconfirmed';
    const label = `WinGet ${source.id} · ${rightText}`;
    const svg = renderFlatBadgeSvg({
      rightText, ariaLabel: label, titleText: label,
      color: status === 'match' ? '#087D5C' : status === 'upstream-newer' ? '#A6550A' : '#64748B',
      styleOpts: { style: c.req.query('style') === 'flat-square' ? 'flat-square' : 'flat' }
    });
    if (result && !result.stale) c.header('Cache-Control', 'public, max-age=60, s-maxage=60');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cross-Origin-Resource-Policy', 'cross-origin');
    c.header('Content-Type', 'image/svg+xml; charset=utf-8');
    return c.body(svg);
  });
}
