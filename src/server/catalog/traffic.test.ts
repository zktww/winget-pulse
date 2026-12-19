import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, HEAD, POST } from '../../../api/index.js';
import { github, pull } from '../../../tests/github.js';
import { CATALOG_PAGE_SIZE } from '../../shared/catalog.js';
import { app } from '../app.js';
import { forceSyncAll, getCatalogHubSliceFast, listCatalogPackages } from '../store.js';
import { readCatalogRows } from './pages.js';

const { read, write, metric } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), metric: vi.fn() }));
vi.mock('@vercel/functions', () => ({
  getCache: () => ({ get: read, set: write }),
  waitUntil: () => {}, metric
}));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => github(url)));
  vi.stubEnv('GITHUB_TOKEN', 'test');
});
afterEach(() => {
  read.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('stops declared Reflectionbot requests before SSR, upstream calls and event ingestion', async () => {
  const headers = { 'user-agent': 'Mozilla/5.0 (compatible; Reflectionbot/1.0; +https://reflection.ai/bot) Chrome/159',
    'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  const root = 'https://winget.zktww.cn/api/index?__path=';
  for (const path of ['seo&__route=/packages', 'seo&__route=/pack', 'packages&mode=inflight',
    'v2/overview', 'badge/pkg/Git.Git.svg']) {
    const response = await GET(new Request(root + path, { headers }));
    expect(response.status, path).toBe(403);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('cdn-cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
  }
  expect((await HEAD(new Request(root + 'packages', { headers }))).status).toBe(403);
  const res = await POST(new Request(root + 'event', { method: 'POST', headers, body: '{"event":"watch_first"}' }));
  expect(res.status).toBe(204);
  expect(await (await GET(new Request(root + 'robots.txt', { headers }))).text()).toContain('Reflectionbot');
  expect(fetch).not.toHaveBeenCalled();
  expect(metric).not.toHaveBeenCalled();
  for (const agent of ['Googlebot', 'Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'NotReflectionbot', 'Chrome/159', '']) {
    const page = await GET(new Request(root + 'seo&__route=/packages', { headers: { 'user-agent': agent } }));
    expect(page.status).toBe(200);
    expect(page.headers.get('vary')).toBe('Accept');
  }
});

it('rejects invalid catalog parameters before fetching live data', async () => {
  for (const query of ['category=bad&mode=inflight', 'mode=invalid', 'limit=0', 'limit=foo',
    'offset=9007199254740992', 'offset=-1', 'offset=0.5']) {
    const res = await app.request('/api/packages?' + query);
    expect(res.status, query).toBe(400);
    expect(res.headers.get('cdn-cache-control')).toBe('no-store');
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('reuses only public pages for the same immutable database and skips out-of-range reads', () => {
  const first = new DatabaseSync(':memory:');
  const next = new DatabaseSync(':memory:');
  try {
    for (const db of [first, next]) {
      db.exec(`CREATE TABLE packages (id TEXT, name TEXT, moniker TEXT, publisher TEXT, category TEXT);
        INSERT INTO packages VALUES ('B.App', 'App', '', 'B', 'dev'), ('A.App', 'App', '', 'A', 'media')`);
    }
    next.exec("DELETE FROM packages WHERE id = 'A.App'");
    const prepare = vi.spyOn(first, 'prepare');
    const page = (db: DatabaseSync, offset = 0) => readCatalogRows(db, null, null, CATALOG_PAGE_SIZE, offset);
    expect(page(first).rows.map(r => r.id)).toEqual(['A.App', 'B.App']);
    prepare.mockClear();
    expect(page(first).total).toBe(2);
    expect(page(first, Number.MAX_SAFE_INTEGER)).toEqual({ rows: [], total: 2 });
    expect(prepare).not.toHaveBeenCalled();
    expect(page(next).rows.map(r => r.id)).toEqual(['B.App']);
    expect(readCatalogRows(first, 'dev', null, CATALOG_PAGE_SIZE, 0).total).toBe(1);
    const publisher = () => readCatalogRows(first, null, 'A', CATALOG_PAGE_SIZE, 0);
    expect(publisher().total).toBe(1);
    prepare.mockClear();
    expect(publisher().rows[0].id).toBe('A.App');
    expect(prepare).toHaveBeenCalled();
  } finally {
    first.close();
    next.close();
  }
});

it('refreshes the PR overlay on cached SSR pages and uses the short CDN profile for active entries', async () => {
  const { items } = await getCatalogHubSliceFast(null, 1);
  const id = items.find(p => /^[a-z0-9-]+\.[a-z0-9.-]+$/i.test(p.id))!.id;
  vi.stubGlobal('fetch', async (url: string) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/pulls') && u.searchParams.get('state') === 'open') {
      return Response.json([pull(501001, id)]);
    }
    return github(url);
  });
  await forceSyncAll();
  const page = await app.request('/api/packages?category=all&lang=zh');
  expect(page.headers.get('cdn-cache-control')).toContain('s-maxage=60,');
  expect(await page.json()).not.toHaveProperty('snapshotFresh');
  expect((await listCatalogPackages({})).items.find(p => p.id === id)?.inflight?.prNumber).toBe(501001);
  expect((await getCatalogHubSliceFast(null, 1)).items.find(p => p.id === id)?.inflight).toBeNull();
  vi.stubGlobal('fetch', async (url: string) => github(url));
  await forceSyncAll();
  expect((await listCatalogPackages({})).items.find(p => p.id === id)?.inflight).toBeNull();
  const fresh = await app.request('/api/packages');
  expect(fresh.headers.get('cdn-cache-control')).toContain('s-maxage=1800,');
  expect(await fresh.json()).not.toHaveProperty('snapshotFresh');
  for (const mode of ['inflight', 'unlisted']) {
    const empty = await app.request('/api/packages?mode=' + mode);
    expect(empty.headers.get('cdn-cache-control')).toContain('s-maxage=60,');
    expect(await empty.json()).toEqual({ items: [], partial: true, total: 0, upstreamTotal: 0 });
  }
});

it.each(['missing', 'stale', 'partial'])('never caches catalog results from a %s PR snapshot', async state => {
  vi.resetModules();
  const { app: isolated } = await import('../app.js');
  const { forceSyncAll: refresh } = await import('../store.js');
  if (state !== 'missing') {
    read.mockImplementation(async (key: string) => key.startsWith('pr-snapshot:') ? {
      complete: state !== 'partial', fetchedAtMs: Date.now() - (state === 'stale' ? 360_000 : 0),
      inflightPrs: [], globalCounts: { totalOpen: 0, moderatorNewPkg: 0 }
    } : undefined);
  }
  // Hold the background refresh until the nonblocking reads have returned.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', async (url: string) => { await gate; return github(url); });
  try {
    const queries = ['', 'q=Git.Git', 'command=git', 'command=%25', 'offset=1000000'];
    // Live-only filters wait on a cold start, but can read partial or stale data.
    if (state !== 'missing') queries.push('mode=unlisted', 'mode=inflight');
    for (const query of queries) {
      const res = await isolated.request('/api/packages?' + query);
      expect(res.status, query).toBe(200);
      expect(res.headers.get('cache-control'), query).toBe('no-store');
      expect(res.headers.get('cdn-cache-control'), query).toBe('no-store');
      const body = await res.json();
      expect(body).not.toHaveProperty('snapshotFresh');
      if (query.startsWith('mode=')) expect(body).toEqual({ items: [], partial: true, total: 0, upstreamTotal: 0 });
    }
  } finally {
    release();
    await refresh();
  }
  expect((await isolated.request('/api/packages')).headers.get('cdn-cache-control')).toContain('s-maxage=1800,');
});

it('joins identical remote lookups, retries after failure and keeps free text out of cache keys', async () => {
  await forceSyncAll();
  let reads = 0;
  const q = 'Missing.PrivateExample789';
  vi.stubGlobal('fetch', async (url: string) => {
    if (new URL(url).searchParams.get('q')?.includes(q)) {
      if (++reads === 1) return new Response(null, { status: 503 });
    }
    return github(url);
  });
  const query = () => listCatalogPackages({ q });
  const failed = await Promise.allSettled([query(), query()]);
  expect(failed.map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(reads).toBe(1);
  await Promise.all([query(), query()]);
  await query();
  expect(reads).toBe(2);
  const keys = write.mock.calls.map(([key]) => key).filter(k => k.startsWith('pr-search:'));
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(/^pr-search:v6:[a-f0-9]{64}$/);
});
