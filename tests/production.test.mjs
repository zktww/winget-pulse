import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { checkProduction, runProductionChecks as runCliChecks } from '../scripts/check-production.mjs';
import { CATALOG_CATEGORIES } from '../src/shared/catalog.ts';
import { guides } from '../src/shared/guides.ts';
import { PRESET_PACKS } from '../src/shared/presetPacks.ts';

// Run with either the dependency-free Node runner or the project's Vitest suite.
const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');
// Exercise both the bundled server entry and the standalone CLI without installing a loader on Actions.
const runProductionChecks = process.env.VITEST ?
  (await import('../src/server/production-checks.ts')).runProductionChecks : runCliChecks;
const now = Date.parse('2026-12-13T12:00:00Z');
const origin = 'https://winget.zktww.cn';
const ago = minutes => new Date(now - minutes * 60_000).toISOString();
const core = ['/', '/queue', '/packages', '/pack', '/updates', '/guides',
  ...guides.map(g => '/guides/' + g.slug),
  ...CATALOG_CATEGORIES.map(c => '/packages?category=' + c.id),
  ...PRESET_PACKS.map(pack => '/pack?preset=' + pack.key)
];
const packages = ['/p/Git.Git', '/p/7zip.7zip', '/p/AT%26T.Example', "/p/Example.Owner'sTool"];
const catalogHash = paths => createHash('sha256').update(paths.join('\n')).digest('hex').slice(0, 16);
const version = catalogHash(packages);
const robots = [
  'User-agent: *', 'Allow: /', 'User-agent: Googlebot', 'Allow: /',
  'User-agent: Reflectionbot', 'Disallow: /', '',
  ...['/sitemaps/core.xml', '/sitemaps/packages.xml', '/sitemap.xml', '/sitemap.txt'].map(p => 'Sitemap: ' + origin + p)
].join('\n');
const headersFor = (total, hash = version) => ({ 'X-Pulse-Catalog': hash, 'X-Pulse-Packages': String(total) });
const text = (paths, headers) => new Response(paths.map(path => origin + path + '\n').join(''), {
  headers: { 'content-type': 'text/plain; charset=utf-8', ...headers }
});
const xml = (root, paths, headers) => new Response(
  `<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
  paths.map(path => {
    const item = root === 'urlset' ? 'url' : 'sitemap';
    return `<${item}><loc>${origin}${path.replaceAll("'", '&#39;')}</loc></${item}>`;
  }).join('') + `</${root}>`, { headers: { 'content-type': 'application/xml; charset=utf-8', ...headers } }
);

function fixture({ status = 'fresh', sampleAge = 3, sourceAge = 150, catalogAge = 150, ids = packages } = {}) {
  const metadata = headersFor(ids.length, catalogHash(ids));
  const endpoints = {
    '/api/health': () => Response.json({ ok: true, service: 'winget-pulse', version: '3.4.2' }),
    ...Object.fromEntries(['pack', 'packages'].map(page => ['/' + page, (_, url) => new Response(
      url.searchParams.has('preset') ? `<link rel="canonical" href="${url.href}">` :
        `<html lang="${url.searchParams.get('lang') || 'zh-CN'}"><meta name="robots" content="noindex, follow" /><section data-pulse-shell="${page}"></section><script src="/assets/app.hash.js"></script></html>`,
      { headers: { 'content-type': 'text/html' } }
    )])),
    '/api/health/eta': () => Response.json({ ok: true, status: 'fresh', sampledAt: ago(120), samples: 1000 }),
    '/api/v2/overview': () => Response.json({
      status, syncedAt: ago(sampleAge),
      cdnMeta: { totalPackages: ids.length, lastModified: ago(catalogAge), sourceVersion: 'test' }
    }),
    '/cache/source2.msix': () => new Response(null, { headers: { 'last-modified': ago(sourceAge) } }),
    '/api/search': () => Response.json({ packages: [{ id: 'Python.Python.3.12', latestVersion: '3.12.10' }] }),
    '/p/Git.Git': () => new Response(
      `<link rel="canonical" href="${origin}/p/Git.Git" /><script type="application/ld+json">{"@type":"SoftwareApplication"}</script><h1>Git</h1>`,
      { headers: { 'content-type': 'text/html' } }
    ),
    '/badge/pkg/Git.Git.svg': () => new Response('<svg><title>winget Git.Git: v2.56.1.2</title></svg>',
      { headers: { 'content-type': 'image/svg+xml' } }),
    '/robots.txt': () => new Response(robots),
    '/sitemap.xml': () => xml('sitemapindex', ['/sitemaps/core.xml', '/sitemaps/packages.xml']),
    '/sitemaps/core.xml': () => xml('urlset', core),
    '/sitemaps/packages.xml': () => xml('urlset', ids, metadata),
    '/sitemap.txt': () => text([...core, ...ids], metadata)
  };
  for (let i = 0; i < 4; i++) {
    endpoints[`/sitemaps/packages-${i + 1}.xml`] = () => xml('urlset', ids.filter((_, n) => n % 4 === i), metadata);
  }
  const calls = {}, sitemapRequests = [], reports = [], pauses = [];
  async function fetchImpl(input, init) {
    const url = new URL(input);
    const path = url.pathname;
    const upstream = path === '/cache/source2.msix';
    assert.equal(url.origin, upstream ? 'https://cdn.winget.microsoft.com' : origin);
    assert.equal(init.method, upstream ? 'HEAD' : 'GET');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(Object.keys(init.headers), ['User-Agent']);
    assert.ok(init.signal instanceof AbortSignal);
    if (path === '/api/search') assert.equal(url.searchParams.get('local'), '1');
    if (path.startsWith('/sitemap')) sitemapRequests.push(url.pathname + url.search);
    calls[path] = (calls[path] ?? 0) + 1;
    return endpoints[path](calls[path], url);
  }
  const options = {
    fetchImpl, clock: () => now,
    pause: async ms => { pauses.push(ms); },
    report: line => reports.push(JSON.parse(line))
  };
  const run = (retry = false) => checkProduction({ ...options, retry });
  const inspect = (overrides = {}) => runProductionChecks({ ...options, ...overrides });
  return { run, inspect, fetchImpl, calls, sitemapRequests, reports, pauses, endpoints };
}

test('a stable Microsoft index does not age out and PR lag is reported independently', async () => {
  const monitor = fixture({ status: 'partial' });
  assert.deepEqual(await monitor.run(true), []);
  assert.equal(monitor.calls['/api/v2/overview'], 1);
  assert.equal(monitor.reports.find(item => item.name === 'catalog').lagSeconds, 0);
  assert.equal(monitor.reports.find(item => item.name === 'prSample').ageSeconds, 180);
  assert.equal(monitor.reports.find(item => item.name === 'prSample').status, 'partial');
  assert.deepEqual(monitor.pauses, []);
});

test('checks archive age independently of live PRs and retries only the failing archive', async () => {
  const m = fixture();
  const eta = (minutes, samples = 100) => Response.json({ ok: true, status: 'fresh', sampledAt: ago(minutes), samples });
  m.endpoints['/api/health/eta'] = n => n === 1 ? new Response(null, { status: 503 }) : eta(36 * 60);
  assert.deepEqual(await m.run(true), []);
  assert.equal(m.reports.at(-1).warning, true);
  assert.equal(m.calls['/api/health/eta'], 2);
  assert.equal(m.calls['/api/v2/overview'], 1);
  for (const [age, count] of [[48 * 60, 20], [-10, 10], [1, 0]]) {
    const monitor = fixture();
    monitor.endpoints['/api/health/eta'] = () => eta(age, count);
    assert.deepEqual(await monitor.run(), ['etaArchive']);
  }
});

test('a stale PR snapshot cannot be hidden by an up-to-date catalog and vice versa', async () => {
  assert.deepEqual(await fixture({ sampleAge: 21, status: 'stale' }).run(), ['prSample']);
  assert.deepEqual(await fixture({ sourceAge: 40, catalogAge: 101 }).run(), ['catalog']);
  assert.deepEqual(await fixture({ sampleAge: -5, catalogAge: -5 }).run(), ['catalog', 'prSample']);
  const monitor = fixture();
  monitor.endpoints['/cache/source2.msix'] = () => new Response(null);
  assert.deepEqual(await monitor.run(), ['catalog']);
});

test('only a second failure of the same check is fatal and healthy routes are not retried', async () => {
  const monitor = fixture({ sampleAge: 21 });
  const health = monitor.endpoints['/api/health'];
  monitor.endpoints['/api/health'] = n => n === 1 ? new Response(null, { status: 503 }) : health();
  assert.deepEqual(await monitor.run(true), ['prSample']);
  assert.deepEqual(monitor.pauses, [60_000]);
  assert.equal(monitor.calls['/api/health'], 2);
  assert.equal(monitor.calls['/api/v2/overview'], 2);
  assert.equal(monitor.calls['/cache/source2.msix'], 1);
  assert.equal(monitor.calls['/sitemap.xml'], 1);
});

test('returns success after recovery and does not cache the failed overview', async () => {
  const monitor = fixture();
  const overview = monitor.endpoints['/api/v2/overview'];
  monitor.endpoints['/api/v2/overview'] = n => n === 1 ? Response.json({}) : overview();
  assert.deepEqual(await monitor.run(true), []);
  assert.equal(monitor.calls['/api/v2/overview'], 2);
  assert.equal(monitor.calls['/api/search'], 1);
});

test('rejects plausible HTTP 200 fallbacks and incomplete package sitemaps', async () => {
  const monitor = fixture();
  monitor.endpoints['/api/search'] = () => Response.json({ packages: [{ id: 'Python.Python.3.11' }] });
  monitor.endpoints['/p/Git.Git'] = () => new Response('<div id="root"></div>', { headers: { 'content-type': 'text/html' } });
  monitor.endpoints['/badge/pkg/Git.Git.svg'] = () => new Response('<svg><title>unlisted</title></svg>',
    { headers: { 'content-type': 'image/svg+xml' } });
  monitor.endpoints['/sitemaps/packages-1.xml'] = () => xml('urlset', []);
  assert.deepEqual(await monitor.run(), ['search', 'packagePage', 'badge', 'sitemap']);
});

test('verifies deployed edge rewrites and does not mistake the SPA fallback for a static query page', async () => {
  const monitor = fixture();
  monitor.endpoints['/pack'] = () => new Response('<div id="root"></div>', { headers: { 'content-type': 'text/html' } });
  assert.deepEqual(await monitor.run(), ['staticRoutes']);
  assert.equal(monitor.calls['/api/health'], 1);
  const missingScript = fixture();
  missingScript.endpoints['/packages'] = () => new Response(
    '<html lang="zh-CN"><meta name="robots" content="noindex, follow"><link href="/assets/app.hash.css"><section data-pulse-shell="packages"></section></html>',
    { headers: { 'content-type': 'text/html' } });
  assert.deepEqual(await missingScript.run(), ['staticRoutes']);
  const shadowed = fixture();
  const normalPack = shadowed.endpoints['/pack'];
  shadowed.endpoints['/pack'] = () => normalPack(1, new URL(origin + '/pack?ids=Git.Git&lang=en'));
  assert.deepEqual(await shadowed.run(), ['staticRoutes']);
  const prior = fixture();
  prior.endpoints['/api/health'] = () => Response.json({ ok: true, service: 'winget-pulse', version: '3.4.1' });
  prior.endpoints['/robots.txt'] = () => new Response(robots.split('\n').filter(l => !l.includes('/sitemaps/')).join('\n'));
  assert.deepEqual(await prior.run(), []);
  assert.equal(prior.calls['/pack'], undefined);
  assert.ok(prior.reports.find(r => r.name === 'staticRoutes').skipped);
});

test('rejects a broken index before trying any shard URL', async () => {
  const monitor = fixture();
  monitor.endpoints['/sitemap.xml'] = () => xml('sitemapindex', ['/sitemaps/core.xml', '/sitemaps/packages-2.xml']);
  assert.deepEqual(await monitor.run(), ['sitemap']);
  assert.equal(monitor.calls['/sitemaps/core.xml'], undefined);
});

test('checks Google access and direct sitemap discovery independently of the sitemap downloads', async () => {
  for (const broken of [
    robots.replace('Googlebot\nAllow: /', 'Googlebot\nDisallow: /'),
    robots + '\nUser-agent: Googlebot\nDisallow: /guides',
    robots.replace('/sitemap.xml', '/missing.xml'),
    robots.replace('/sitemaps/core.xml', '/core.xml'),
    robots.replace('/sitemaps/packages.xml', '/sitemaps/packages-1.xml')
  ]) {
    const monitor = fixture();
    monitor.endpoints['/robots.txt'] = n => new Response(n === 1 ? broken : robots);
    assert.deepEqual(await monitor.run(true), []);
    assert.equal(monitor.calls['/robots.txt'], 2);
    assert.equal(monitor.calls['/sitemap.xml'], 1);
    assert.equal(monitor.reports.at(-1).sitemaps, 4);
  }
});

test('rejects sitemap links wrapped in invalid XML or served with corrupt UTF-8', async () => {
  const valid = await xml('sitemapindex', ['/sitemaps/core.xml', '/sitemaps/packages.xml']).text();
  for (const body of [
    valid.replace('sitemaps.org', 'example.net'),
    valid.replace('</sitemap>', '</url>'),
    '<?xml version="1.0" encoding="UTF-16"?>' + valid,
    Buffer.concat([Buffer.of(0xff), Buffer.from(valid)])
  ]) {
    const monitor = fixture();
    monitor.endpoints['/sitemap.xml'] = () => new Response(body, { headers: { 'content-type': 'application/xml' } });
    assert.deepEqual(await monitor.run(), ['sitemap']);
    assert.deepEqual(monitor.sitemapRequests, ['/sitemap.xml']);
  }
});

test('reads every fixed sitemap, regardless of the independently refreshed overview version', async () => {
  const monitor = fixture();
  monitor.endpoints['/api/v2/overview'] = () => Response.json({
    status: 'fresh', syncedAt: ago(1), cdnMeta: { totalPackages: 5_001, lastModified: ago(150) }
  });
  assert.deepEqual(await monitor.run(), []);
  assert.equal(monitor.sitemapRequests.length, 8);
  const result = monitor.reports.find(r => r.name === 'sitemap');
  assert.equal(result.coreUrls, 51);
  assert.equal(result.packages, packages.length);
  assert.equal(result.catalog, version);
  assert.equal(result.rechecked, false);
});

test('detects 107 missing packages and 107 repeated across legacy shards despite the correct total', async () => {
  const ids = Array.from({ length: 17_358 }, (_, i) => '/p/Example.Item' + i);
  const monitor = fixture({ ids });
  const shard = ids.filter((_, n) => n % 4 === 2);
  shard.splice(0, 107, ...ids.filter((_, n) => n % 4 === 3).slice(0, 107));
  monitor.endpoints['/sitemaps/packages-3.xml'] = () => xml('urlset', shard, headersFor(ids.length, catalogHash(ids)));
  assert.deepEqual(await monitor.run(), ['sitemap']);
  assert.match(monitor.reports.find(r => r.name === 'sitemap').error, /107 missing, 0 unexpected, 107 duplicate/);
  assert.equal(monitor.sitemapRequests.length, 8);
});

test('rejects missing, duplicate and transient core paths, package drift, bad headers and incomplete text', async () => {
  const headers = headersFor(packages.length);
  for (const [path, response] of [
    ['/sitemaps/core.xml', xml('urlset', [...core, '/pr/482214'])],
    ['/sitemaps/core.xml', xml('urlset', [...core.slice(1), '/other'])],
    ['/sitemaps/core.xml', xml('urlset', [...core, '/guides'])],
    ['/sitemaps/packages.xml', xml('urlset', [...packages.slice(1), packages[1]], headers)],
    ['/sitemaps/packages.xml', xml('urlset', packages.slice(1), headers)],
    ['/sitemaps/packages.xml', xml('urlset', [...packages.slice(1), '/pr/482214'], headers)],
    ['/sitemaps/packages-2.xml', xml('urlset', ['/p/Unexpected.ID'], headers)],
    ['/sitemaps/packages-3.xml', xml('urlset', [packages[2]], headersFor(8))],
    ['/sitemaps/packages-4.xml', new Response(null, { status: 404 })],
    ['/sitemap.txt', text([...core, ...packages])],
    ['/sitemap.txt', text([...core, ...packages], headersFor(packages.length, 'invalid'))],
    ['/sitemap.txt', text([...core, ...packages, packages[0]], headers)],
    ['/sitemap.txt', text([...core, ...packages.slice(1), '/p/Unexpected.ID'], headers)],
    ['/sitemap.txt', text([...core.slice(1), ...packages], headers)]
  ]) {
    const monitor = fixture();
    monitor.endpoints[path] = () => response;
    assert.deepEqual(await monitor.run(), ['sitemap'], path);
  }
});

test('catches a changed package list carrying a stale snapshot fingerprint', async () => {
  const monitor = fixture();
  monitor.endpoints['/sitemaps/packages.xml'] = () => xml('urlset', packages.toReversed(), headersFor(packages.length));
  assert.deepEqual(await monitor.run(), ['sitemap']);
  assert.match(monitor.reports.find(r => r.name === 'sitemap').error, /does not match X-Pulse-Catalog/);
});

test('rejects foreign URLs in an index without following any link', async () => {
  const monitor = fixture();
  monitor.endpoints['/sitemap.xml'] = () => new Response(
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap>' +
    '<loc>https://example.net/sitemaps/packages.xml</loc></sitemap></sitemapindex>',
    { headers: { 'content-type': 'application/xml' } });
  assert.deepEqual(await monitor.run(), ['sitemap']);
  assert.deepEqual(monitor.sitemapRequests, ['/sitemap.xml']);
});

test('rechecks all files once with the same query on version skew and reports persistent mismatches', async () => {
  for (const recover of [true, false]) {
    const monitor = fixture();
    const path = '/sitemaps/packages-3.xml';
    const normal = monitor.endpoints[path];
    monitor.endpoints[path] = n => recover && n > 1 ? normal()
      : xml('urlset', ['/p/Old.ID'], headersFor(5, '3a7c60b737b48a00'));
    assert.deepEqual(await monitor.run(), recover ? [] : ['sitemap']);
    const result = monitor.reports.find(r => r.name === 'sitemap');
    if (recover) assert.equal(result.rechecked, true);
    else assert.match(result.error, /Mixed sitemap catalog versions after recheck.*packages-3.xml=3a7c60b737b48a00/);
    assert.equal(monitor.sitemapRequests.length, 16);
    const first = monitor.sitemapRequests.slice(0, 8);
    assert.deepEqual(monitor.sitemapRequests.slice(8), first.map(name => name + '?audit=' + now));
    assert.equal(monitor.calls['/api/v2/overview'], 1);
  }
});

test('rechecks ?audit= sequentially so concurrent uncached probes do not fan out onto a cold instance', async () => {
  const monitor = fixture();
  let inFlight = 0;
  let maxAuditConcurrency = 0;
  const baseFetch = async (input, init) => {
    const url = new URL(input);
    const isAudit = url.searchParams.has('audit');
    inFlight++;
    if (isAudit) maxAuditConcurrency = Math.max(maxAuditConcurrency, inFlight);
    try {
      await Promise.resolve();
      // Simulate concurrent overflow (>1 in-flight request) hitting a cold instance with an older catalog.
      if (inFlight > 1 && url.pathname === '/sitemaps/packages-3.xml') {
        return xml('urlset', ['/p/Old.ID'], headersFor(5, '3a7c60b737b48a00'));
      }
      monitor.calls[url.pathname] = (monitor.calls[url.pathname] ?? 0) + 1;
      return monitor.endpoints[url.pathname](monitor.calls[url.pathname], url);
    } finally {
      inFlight--;
    }
  };
  const failed = await checkProduction({
    fetchImpl: baseFetch,
    clock: () => now,
    report: line => monitor.reports.push(JSON.parse(line))
  });
  assert.deepEqual(failed, []);
  assert.equal(maxAuditConcurrency, 1);
  assert.equal(monitor.reports.find(r => r.name === 'sitemap').rechecked, true);
});

test('passes ?refresh=1 on overview retry so stale CDN snapshots do not mask a completed catalog hot-swap', async () => {
  const monitor = fixture({ sourceAge: 10 });
  const overviewQueries = [];
  const baseFetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === '/api/v2/overview') {
      overviewQueries.push(url.search);
      const isRefresh = url.searchParams.get('refresh') === '1';
      return Response.json({
        status: 'fresh',
        syncedAt: ago(2),
        cdnMeta: {
          totalPackages: packages.length,
          lastModified: ago(isRefresh ? 10 : 420),
          sourceVersion: isRefresh ? 'live' : 'bundled'
        }
      });
    }
    if (url.pathname === '/cache/source2.msix') {
      return new Response(null, { headers: { 'last-modified': ago(10) } });
    }
    monitor.calls[url.pathname] = (monitor.calls[url.pathname] ?? 0) + 1;
    return monitor.endpoints[url.pathname](monitor.calls[url.pathname], url);
  };
  const failed = await checkProduction({
    fetchImpl: baseFetch,
    retry: true,
    clock: () => now,
    pause: async ms => { monitor.pauses.push(ms); },
    report: line => monitor.reports.push(JSON.parse(line))
  });
  assert.deepEqual(failed, []);
  assert.deepEqual(overviewQueries, ['', '?refresh=1']);
  assert.deepEqual(monitor.pauses, [60_000]);
});

test('full and basic sweeps account for real probes, including shared requests and decoded body bytes', async () => {
  const full = fixture();
  const result = await full.inspect({ scope: 'full', retry: true });
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.checked, 10);
  assert.equal(result.requests, 19);
  assert.equal(result.retries, 0);
  assert.equal(result.warning, false);
  assert.ok(Number.isInteger(result.durationMs) && result.durationMs >= 0);

  const basic = fixture();
  basic.endpoints['/cache/source2.msix'] = () => new Response(null, {
    headers: { 'last-modified': ago(150), 'content-length': '7500000' }
  });
  basic.endpoints['/api/health'] = () => Response.json({ ok: true, service: 'winget-pulse', version: '3.4.3', title: '目录' });
  const quick = await basic.inspect({ scope: 'basic' });
  assert.equal(quick.checked, 5);
  assert.deepEqual(quick.failed, []);
  assert.deepEqual(quick.skipped, []);
  assert.equal(quick.requests, 5);
  assert.deepEqual(basic.sitemapRequests, []);
  let bytes = 0;
  for (const path of ['/api/health', '/api/health/eta', '/api/v2/overview', '/api/search']) {
    bytes += (await basic.endpoints[path]().arrayBuffer()).byteLength;
  }
  assert.equal(quick.bytes, bytes);
  assert.ok(result.bytes > quick.bytes);
});

test('distinguishes a skipped deployment check from a completed ten-check sweep', async () => {
  const m = fixture();
  m.endpoints['/api/health'] = () => Response.json({ ok: true, service: 'winget-pulse', version: '3.4.1' });
  const result = await m.inspect({ retry: true });
  assert.equal(result.checked, 9);
  assert.deepEqual(result.skipped, ['staticRoutes']);
  assert.deepEqual(result.failed, []);
  assert.equal(result.retries, 0);
});

test('retry totals include only retried probes, retaining unresolved failures and archive warnings', async () => {
  const m = fixture({ sampleAge: 21 });
  m.endpoints['/api/health/eta'] = n => n === 1 ? new Response(null, { status: 503 })
    : Response.json({ ok: true, status: 'warning', sampledAt: ago(37 * 60), samples: 1100 });
  const result = await m.inspect({ retry: true });
  assert.deepEqual(result.failed, ['prSample']);
  assert.equal(result.checked, 10);
  assert.equal(result.retries, 2);
  assert.equal(result.requests, 21);
  assert.equal(result.warning, true);
  assert.deepEqual(m.pauses, [60_000]);
  assert.equal(m.calls['/sitemap.xml'], 1);
});

test('a deadline cancels in-flight network work and suppresses retry', async () => {
  const m = fixture();
  const controller = new AbortController();
  const result = await m.inspect({
    scope: 'basic', retry: true, signal: controller.signal,
    fetchImpl: (input, init) => {
      if (new URL(input).pathname !== '/api/search') return m.fetchImpl(input, init);
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        setImmediate(() => controller.abort());
      });
    }
  });
  assert.deepEqual(result.failed, ['search']);
  assert.equal(result.requests, 5);
  assert.equal(result.retries, 0);
  assert.deepEqual(m.pauses, []);
  const cancelled = await m.inspect({ retry: true, signal: controller.signal });
  assert.equal(cancelled.requests, 0);
  assert.equal(cancelled.failed.length, 10);
});

test('a deadline also interrupts the minute-long retry backoff without losing failures', async () => {
  const m = fixture({ sampleAge: 21 });
  const controller = new AbortController();
  setImmediate(() => controller.abort());
  const result = await m.inspect({ scope: 'basic', retry: true, signal: controller.signal, pause: undefined });
  assert.deepEqual(result.failed, ['prSample']);
  assert.equal(result.requests, 5);
  assert.equal(result.retries, 0);
});
