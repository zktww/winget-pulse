import type { OverviewResponse, PackageDetailResponse } from '../shared/types';
import { classifyPrLabels } from './classifier';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { github, pull } from '../../tests/github';
import { generatePackScript, parseWingetImportText } from '../shared/packParser';
import { packParams, readPackIds } from '../shared/packIds';
import { publicationOf } from '../shared/publication';

// The Vercel SDK uses a process-wide fallback store outside Vercel.
// Keep each simulated upstream scenario isolated while exercising the real in-process cache.
vi.mock('@vercel/functions', () => ({
  getCache: () => ({get: async () => undefined, set: async () => {}}),
  waitUntil: () => {}, metric: () => {}
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('GITHUB_TOKEN', 'fixture-only');
  vi.stubGlobal('fetch', async (url: string) => github(url));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

it('reports the package release version in health and OpenAPI', async () => {
  const { app } = await import('./app');
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  expect(await (await app.request('/api/health')).json()).toMatchObject({ version });
  expect(await (await app.request('/openapi.json')).json()).toMatchObject({ info: { version },
    paths: { '/api/health/monitor': { get: { operationId: 'getProductionMonitor' } } } });
});

it('retains HEAD across the production API rewrite without initiating a signed run', async () => {
  vi.stubEnv('CRON_SECRET', 'fixture-only');
  vi.stubEnv('PULSE_USAGE_REST_TOKEN', undefined);
  vi.stubEnv('PULSE_USAGE_REST_URL', undefined);
  vi.stubEnv('PULSE_MONITOR_REST_TOKEN', undefined);
  vi.stubEnv('PULSE_MONITOR_REST_URL', undefined);
  const fetchMock = vi.fn(async () => Response.json({ workflow_runs: [] }));
  vi.stubGlobal('fetch', fetchMock);
  const { HEAD, GET } = await import('../../api/index');
  const request = new Request('https://example.org/api/index?__path=health/jobs', {
    method: 'HEAD', headers: { authorization: 'Bearer fixture-only', 'user-agent': 'vercel-cron/1.0' }
  });
  const result = await HEAD(request);
  expect(result.status).toBe(503);
  expect(await result.text()).toBe('');
  const monitor = await GET(new Request('https://example.org/api/index?__path=health/monitor'));
  expect(await monitor.json()).toMatchObject({ status: 'unavailable', lastCheckedAt: null, history: [] });
  expect(fetchMock).toHaveBeenCalledOnce();
});

// Advancing the PR clock also triggers the background catalog HEAD probe.
// Keep it pinned to whichever database (real or fixture) this run loaded.
function sameCatalog(url: string, dataDir: string) {
  if (!url.startsWith('https://cdn.winget.microsoft.com/')) return github(url);
  const { etag } = JSON.parse(fs.readFileSync(dataDir + '/catalog-meta.json', 'utf8'));
  return new Response(null, { headers: { etag } });
}

describe('snapshot and failure semantics', () => {
  it.each([403, 503, 'timeout'])('never reports synthetic activity or false 404 on %s', async status => {
    vi.stubGlobal('fetch', async () => {
      if (status === 'timeout') throw new DOMException('timeout', 'TimeoutError');
      return new Response(null, {status: Number(status)});
    });
    const { app } = await import('./app');
    for (const path of ['/api/overview', '/api/queue', '/api/prs/482214',
        '/api/updates', '/updates.rss', '/updates.atom', '/api/seo?__route=/updates',
        '/api/seo?__route=/pr/482214', '/api/seo?__route=/p/zktww.ChatGPTInstaller',
        '/api/packages/zktww.ChatGPTInstaller', '/api/author/example']) {
      const res = await app.request(path);
      expect(res.status, path).toBe(503);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.text()).not.toContain('noindex');
    }
    expect((await app.request('/api/search?q=Git.Git&local=1')).status).toBe(200);
    expect((await app.request('/api/packages/Git.Git')).status).toBe(200);
  });

  it('joins a quick refresh for concurrent overview and feed requests', async () => {
    vi.useFakeTimers();
    const { getOverviewData, getRecentUpdates, resolveBundledDataDir } = await import('./store');
    const first = await getOverviewData();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const fetcher = vi.fn(async (url: string) => sameCatalog(url, resolveBundledDataDir()));
    vi.stubGlobal('fetch', fetcher);
    const [next, feed] = await Promise.all([getOverviewData(), getRecentUpdates()]);
    expect(next.status).toBe('fresh');
    expect(next.syncedAt).not.toBe(first.syncedAt);
    expect(feed.syncedAt).toBe(next.syncedAt);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/graphql'))).toHaveLength(1);
  });

  it('bounds the wait on a slow upstream and recovers after it completes', async () => {
    vi.useFakeTimers();
    const { getOverviewData, forceSyncAll, resolveBundledDataDir } = await import('./store');
    const first = await getOverviewData();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    let unblock!: () => void;
    const gate = new Promise<void>(resolve => { unblock = resolve; });
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/graphql')) await gate;
      return sameCatalog(url, resolveBundledDataDir());
    });
    const pending = getOverviewData();
    await vi.advanceTimersByTimeAsync(950);
    expect(await pending).toMatchObject({ status: 'stale', syncedAt: first.syncedAt });
    unblock();
    await forceSyncAll();
    expect((await getOverviewData()).status).toBe('fresh');
  });

  it('reports true zero and preserves the original sync time on refresh failure', async () => {
    const { getOverviewData, forceSyncAll } = await import('./store');
    const first = await getOverviewData();
    expect(first.status).toBe('fresh');
    expect(first.funnel.totalOpen).toBe(0);
    expect(first.velocity.mergedNewPkg7d).toBe(0);
    expect(first.velocity.p50NewPkgMinutes).toBeNull();
    vi.stubGlobal('fetch', async () => new Response(null, {status: 503}));
    await expect(forceSyncAll()).rejects.toThrow();
    const next = await getOverviewData();
    expect(next.status).toBe('stale');
    expect(next.syncedAt).toBe(first.syncedAt);
  });

  it('does not interpolate seven days for partial GraphQL data', async () => {
    vi.stubGlobal('fetch', async (url: string) => url.endsWith('/graphql')
      ? Response.json({ data: {totalOpen: {issueCount: 0}}, errors: [{}] }) : github(url));
    const { getOverviewData } = await import('./store');
    expect(await getOverviewData()).toMatchObject({status: 'partial', dailySeries: [],
      velocity: {opened24h: null, netDelta7d: null}});
  });

  it('keeps the latest complete backup if one GraphQL series field is missing', async () => {
    const { getOverviewData, forceSyncAll } = await import('./store');
    const first = await getOverviewData();
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.endsWith('/graphql')) return github(url);
      const {data} = await github(url).json() as { data: Record<string, unknown> };
      delete data.m2;
      return Response.json({data});
    });
    await expect(forceSyncAll()).rejects.toThrow();
    expect(await getOverviewData()).toMatchObject({...first, status: 'stale'});
  });

  it('distinguishes a confirmed missing PR and a superseded version', async () => {
    vi.stubGlobal('fetch', async (url: string) => url.endsWith('/pulls/476977')
      ? Response.json({...pull(476977), title: 'New version: Git.Git version 1.0', state:'closed',
          merged_at: '2026-11-20T15:50:35Z', labels: []}) : github(url));
    const { app } = await import('./app');
    expect((await app.request('/api/prs/555555')).status).toBe(404);
    const badge = await (await app.request('/badge/pr/476977.svg')).text();
    expect(badge).toContain('newer version live');
    expect(badge).not.toContain('syncing');
    const html = await (await app.request('/api/seo?__route=/pr/476977')).text();
    expect(html).toContain('已有后续版本');
    expect(html).not.toContain('等待目录同步');
    const item = { lane: 'update' as const, targetVersion:'1.0', publishedVersion:'1.0', mergedAt: '2025-01-01' };
    expect(publicationOf(item)).toBe('published');
    expect(publicationOf({...item, lane: 'removal'})).toBe('removed');
    expect(publicationOf({...item, publishedVersion: null})).toBe('unconfirmed');
    expect(publicationOf({...item, publishedVersion: null, mergedAt: new Date().toISOString()})).toBe('pending');
  });

  it('retains the in-review PR badge and 7-day ranked backup when secondary rank lookup stalls near the badge deadline', async () => {
    vi.useFakeTimers();
    const { app } = await import('./app');
    const never = new Promise<Response>(() => {});
    let stallPull = true;
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      if (u.pathname === '/search/issues' && (u.searchParams.get('q') ?? '').includes('zktww.ChatGPTInstaller')) {
        return Response.json({ total_count: 1, incomplete_results: false, items: [pull(482214, 'zktww.ChatGPTInstaller')] });
      }
      if (u.pathname.endsWith('/pulls/482214') && stallPull) return never;
      return github(url);
    });
    const coldPromise = app.request('/badge/pkg/zktww.ChatGPTInstaller.svg');
    await vi.advanceTimersByTimeAsync(2300);
    const coldRes = await coldPromise;
    expect(coldRes.status).toBe(200);
    expect(coldRes.headers.get('cdn-cache-control')).toContain('s-maxage=15');
    const coldSvg = await coldRes.text();
    expect(coldSvg).not.toContain('unlisted');
    expect(coldSvg).toContain('in queue v1.0');

    // Once one healthy lookup populates the 7-day backup, a subsequent stall keeps the ranked badge.
    stallPull = false;
    const warmSvg = await (await app.request('/badge/pkg/zktww.ChatGPTInstaller.svg')).text();
    expect(warmSvg).toContain('#1/1');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    stallPull = true;
    const backupPromise = app.request('/badge/pkg/zktww.ChatGPTInstaller.svg');
    await vi.advanceTimersByTimeAsync(2300);
    const backupRes = await backupPromise;
    expect(backupRes.headers.get('cdn-cache-control')).toContain('s-maxage=15');
    expect(await backupRes.text()).toContain('#1/1');
  });
});

describe('version links', () => {
  it('preserves first submissions between merging and catalog publication, including SSR', async () => {
    const recent = { ...pull(505199, 'Sample.NewApp'), state:'closed', merged_at: new Date().toISOString() };
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/pulls/505199')) return Response.json(recent);
      if (u.pathname.endsWith('/pulls') && u.searchParams.get('state') === 'closed') return Response.json([recent]);
      return github(url);
    });
    const { app } = await import('./app');
    const overview = await (await app.request('/api/v2/overview')).json() as OverviewResponse;
    expect(overview.justPublished).toMatchObject([{prNumber:505199,publication:'pending',publishedVersion:null}]);
    const res = await app.request('/api/packages/Sample.NewApp?pr=505199');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({package:{latestVersion:null},linkedPr:{publication:'pending'}});
    const html = await app.request('/api/seo?__route=/p/Sample.NewApp&pr=505199&target=1.0');
    expect(html.status).toBe(200);
    expect(await html.text()).toContain('等待目录同步');
    const md = await app.request('/api/seo?__route=/p/Sample.NewApp.md&pr=505199&target=1.0');
    const text = await md.text();
    expect(text).toContain('winget show -e --id Sample.NewApp');
    expect(text).not.toContain('winget install -e');
  });

  it('resolves package badges, package pages, and icons for merged first submissions without ?pr= before CDN sync', async () => {
    const mergedAt = new Date().toISOString();
    const mergedSearchItem = {
      ...pull(482214, 'Merged.FreshApp'),
      state: 'closed',
      merged_at: undefined,
      pull_request: { merged_at: mergedAt }
    };
    const fakePng = new Uint8Array(220).fill(0x89);
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      if (u.pathname === '/search/issues' && (u.searchParams.get('q') ?? '').includes('Merged.FreshApp')) {
        return Response.json({ total_count: 1, incomplete_results: false, items: [mergedSearchItem] });
      }
      if (u.hostname === 'raw.githubusercontent.com' && u.pathname.includes('/Merged.FreshApp.locale.en-US.yaml')) {
        return new Response('PackageIdentifier: Merged.FreshApp\nPackageUrl: https://freshapp.example.com\n', { status: 200 });
      }
      if (u.hostname === 'www.google.com' && u.pathname === '/s2/favicons') {
        return new Response(fakePng, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      return github(url);
    });

    const { app } = await import('./app');
    const badgeRes = await app.request('/badge/pkg/Merged.FreshApp.svg');
    expect(badgeRes.status).toBe(200);
    const badgeSvg = await badgeRes.text();
    expect(badgeSvg).toContain('syncing');
    expect(badgeSvg).toContain('#0E9F6E');
    expect(badgeSvg).not.toContain('unlisted');

    const detailRes = await app.request('/api/packages/Merged.FreshApp');
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as PackageDetailResponse;
    expect(detailJson.package.id).toBe('Merged.FreshApp');
    expect(detailJson.package.inflight?.publication).toBe('pending');
    expect(detailJson.recentMergedPrs[0]?.prNumber).toBe(482214);

    const seoRes = await app.request('/api/seo?__route=/p/Merged.FreshApp');
    expect(seoRes.status).toBe(200);
    expect(await seoRes.text()).toContain('等待目录同步');

    const iconRes = await app.request('/icon/Merged.FreshApp.png');
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get('content-type')).toBe('image/png');
    expect(iconRes.headers.get('x-icon-status')).toBeNull();

    const pendingFallback = await app.request('/icon/Unlisted.NoSuchPendingPkg999.png');
    expect(pendingFallback.status).toBe(200);
    expect(pendingFallback.headers.get('x-icon-status')).toBe('fallback');
    expect(pendingFallback.headers.get('cdn-cache-control')).toContain('s-maxage=300');
  });

  it('does not adopt a PR belonging to another package or a version from a link', async () => {
    const { app } = await import('./app');
    const detail = await (await app.request('/api/packages/Git.Git?pr=482214')).json() as PackageDetailResponse;
    expect(detail.linkedPr).toBeUndefined();
    const html = await (await app.request('/api/seo?__route=/p/Git.Git&pr=482214&target=99.0')).text();
    expect(html).toContain('目录待确认');
    expect(html).not.toContain('-v 99.0');
    const batch = await (await app.request('/api/packages/batch?ids=Git.Git')).json() as {catalogUpdatedAt:string};
    expect(Date.parse(batch.catalogUpdatedAt)).toBeGreaterThan(0);
  });
});

describe('catalog and pagination', () => {
  it('prefers authoritative update labels to an inaccurate new-package title', () => {
    const result = classifyPrLabels(['New-Manifest','Internal-Error-Dynamic-Scan'],
      'New package: Git.Git version 2.47.0.2', 'newpkg', false);
    expect(result).toMatchObject({lane:'update', stage:'blocked'});
  });

  it('uses the same sort across six pages and filters the snapshot before counting', async () => {
    const rows = Array.from({length:120}, (_, i) => pull(450326 + i, 'Test.App' + i));
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      if (url.endsWith('/graphql')) {
        const {data} = await github(url).json() as { data: Record<string, {issueCount: number}> };
        data.totalOpen.issueCount = 120;
        data.modNewPkg.issueCount = 120;
        return Response.json({data});
      }
      if (u.pathname.endsWith('/pulls') && u.searchParams.get('state') === 'open') {
        const page = Number(u.searchParams.get('page'));
        if (u.searchParams.get('direction') === 'desc') {
          return Response.json([pull(1,'Git.Git'), pull(2,'Google.Chrome'), rows[100], rows[0]]);
        }
        return Response.json(rows.slice((page - 1) * 20, page * 20));
      }
      return github(url);
    });
    const { queryQueuePage, listCatalogPackages } = await import('./store');
    const ids: number[] = [];
    for (let page = 1; page <= 6; page++) {
      ids.push(...(await queryQueuePage({page})).items.map(i => i.prNumber));
    }
    expect(ids).toEqual(rows.map(r => r.number));
    expect(await listCatalogPackages({mode:'inflight',q:'Git.Git',command:'git'})).toMatchObject({
      total:1, items:[{id:'Git.Git'}]
    });
    expect(await listCatalogPackages({mode:'unlisted',offset:240})).toMatchObject({total:2,items:[],partial:true});
  });

  it('lists exactly the runtime catalog in text and XML', async () => {
    const { renderSitemapText, renderPackageShardSitemapXml } = await import('./seo');
    const { getSitemapShardMeta } = await import('./store');
    const meta = await getSitemapShardMeta();
    const urls = (await renderSitemapText()).split('\n').filter(line => line.includes('/p/'));
    expect(new Set(urls).size).toBe(meta.totalPackages);
    const xml: string[] = [];
    for (let i=1; i<=meta.shardCount; i++) {
      const text = (await renderPackageShardSitemapXml(i))!;
      xml.push(...Array.from(text.matchAll(/<loc>(.*?)<\/loc>/g), m => m[1]));
    }
    expect(xml).toHaveLength(urls.length);
    expect(xml.sort()).toEqual([...urls].sort());
  });

  it('bypasses stale CDN POP cache on forceRefresh within a 60s retry window while enforcing a 15s cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T21:52:00Z'));
    const { resolveBundledDataDir: getBaseDir } = await import('./store');
    const baseDir = getBaseDir();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-cat-pop-'));
    try {
      fs.copyFileSync(path.join(baseDir, 'catalog.sqlite'), path.join(tmpDir, 'catalog.sqlite'));
      fs.writeFileSync(
        path.join(tmpDir, 'catalog-meta.json'),
        JSON.stringify({
          etag: 'etag-weekend',
          lastModified: 'Sat, 20 Dec 2026 02:20:00 GMT',
          sourceVersion: '2026.1220.247.24',
          totalPackages: 4
        })
      );
      vi.resetModules();
      vi.stubEnv('PULSE_DATA_DIR', tmpDir);
      vi.stubEnv('VITEST', '');
      const cdnRequests: Array<{ url: string; cacheControl: string | null }> = [];
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        if (!input.startsWith('https://cdn.winget.microsoft.com/')) return github(input);
        const headers = new Headers(init?.headers);
        cdnRequests.push({ url: input, cacheControl: headers.get('cache-control') });
        const hasBypass = new URL(input).searchParams.has('nocache');
        return new Response(null, {
          headers: {
            etag: 'etag-weekend',
            'last-modified': hasBypass
              ? 'Mon, 21 Dec 2026 21:50:00 GMT'
              : 'Sat, 20 Dec 2026 02:20:00 GMT'
          }
        });
      });

      const { getOverviewData } = await import('./store');
      const initial = await getOverviewData(false);
      expect(initial.cdnMeta.lastModified).toBe('Sat, 20 Dec 2026 02:20:00 GMT');
      expect(cdnRequests.some((r) => r.url.includes('nocache='))).toBe(false);
      expect(cdnRequests[0]?.cacheControl).toBe('no-cache');

      // 20s later (<60s retry race, >15s cooldown): forceRefresh must bypass POP cache via ?nocache=
      vi.setSystemTime(Date.now() + 20_000);
      const forced = await getOverviewData(true);
      expect(forced.cdnMeta.lastModified).toBe('Mon, 21 Dec 2026 21:50:00 GMT');
      const bypassCalls = cdnRequests.filter((r) => r.url.includes('nocache='));
      expect(bypassCalls).toHaveLength(1);
      expect(bypassCalls[0]?.cacheControl).toBe('no-cache');

      // 5s later (<15s cooldown): repeated forceRefresh must not hit origin again
      vi.setSystemTime(Date.now() + 5_000);
      await getOverviewData(true);
      expect(cdnRequests.filter((r) => r.url.includes('nocache='))).toHaveLength(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('install packs', () => {
  it('round-trips 89 previously rejected IDs through JSON, bundles and URLs', () => {
    const ids = fs.readFileSync('tests/pack-ids.txt','utf8').trim().split(/\r?\n/);
    expect(ids).toHaveLength(89);
    for (const format of ['json','ubundle'] as const) {
      expect(parseWingetImportText(generatePackScript(ids, format, false).code).ids).toEqual(ids);
    }
    expect(readPackIds(new URLSearchParams(packParams(ids).toString())).ids).toEqual(ids);
    expect(readPackIds(new URLSearchParams('ids=Git.Git,git.git')).ids).toEqual(['Git.Git']);
  });

  it.each([0,1,80,81,95,100,101])('does not truncate %i imported IDs', async size => {
    const ids = Array.from({length:size}, (_,i)=> 'Test.Package'+i);
    expect(parseWingetImportText(JSON.stringify(ids)).ids).toEqual(ids);
    const { app } = await import('./app');
    const res = await app.request('/pack.ps1?' + packParams(ids));
    expect(res.status).toBe(size && size <= 100 ? 200 : 400);
  });
});
