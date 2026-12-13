import assert from 'node:assert/strict';
import { checkProduction } from '../scripts/check-production.mjs';

// Run with either the dependency-free Node runner or the project's Vitest suite.
const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');
const now = Date.parse('2026-12-13T12:00:00Z');
const origin = 'https://winget.zktww.cn';
const ago = minutes => new Date(now - minutes * 60_000).toISOString();
const xml = (root, paths) => new Response(
  `<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
  paths.map(path => {
    const item = root === 'urlset' ? 'url' : 'sitemap';
    return `<${item}><loc>${origin}${path}</loc></${item}>`;
  }).join('') + `</${root}>`, { headers: { 'content-type': 'application/xml; charset=utf-8' } }
);

function fixture({ status = 'fresh', sampleAge = 3, sourceAge = 150, catalogAge = 150 } = {}) {
  const endpoints = {
    '/api/health': () => Response.json({ ok: true, service: 'winget-pulse', version: '3.0.0' }),
    '/api/v2/overview': () => Response.json({
      status, syncedAt: ago(sampleAge),
      cdnMeta: { totalPackages: 2, lastModified: ago(catalogAge), sourceVersion: 'test' }
    }),
    '/cache/source2.msix': () => new Response(null, { headers: { 'last-modified': ago(sourceAge) } }),
    '/api/search': () => Response.json({ packages: [{ id: 'Python.Python.3.12', latestVersion: '3.12.10' }] }),
    '/p/Git.Git': () => new Response(
      `<link rel="canonical" href="${origin}/p/Git.Git" /><script type="application/ld+json">{"@type":"SoftwareApplication"}</script><h1>Git</h1>`,
      { headers: { 'content-type': 'text/html' } }
    ),
    '/badge/pkg/Git.Git.svg': () => new Response('<svg><title>winget Git.Git: v2.56.1.2</title></svg>',
      { headers: { 'content-type': 'image/svg+xml' } }),
    '/sitemap.xml': () => xml('sitemapindex', ['/sitemaps/core.xml', '/sitemaps/packages-1.xml']),
    '/sitemaps/core.xml': () => xml('urlset', ['/', '/queue', '/packages', '/pack']),
    '/sitemaps/packages-1.xml': () => xml('urlset', ['/p/Git.Git', '/p/7zip.7zip'])
  };
  const calls = {}, reports = [], pauses = [];
  async function fetchImpl(input, init) {
    const url = new URL(input);
    const path = url.pathname;
    const upstream = path === '/cache/source2.msix';
    assert.equal(url.origin, upstream ? 'https://cdn.winget.microsoft.com' : origin);
    assert.equal(init.method, upstream ? 'HEAD' : 'GET');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    if (path === '/api/search') assert.equal(url.searchParams.get('local'), '1');
    calls[path] = (calls[path] ?? 0) + 1;
    return endpoints[path](calls[path]);
  }
  const run = (retry = false) => checkProduction({
    fetchImpl, retry, clock: () => now,
    pause: async ms => { pauses.push(ms); },
    report: line => reports.push(JSON.parse(line))
  });
  return { run, calls, reports, pauses, endpoints };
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

test('rejects a broken index before trying any shard URL', async () => {
  const monitor = fixture();
  monitor.endpoints['/sitemap.xml'] = () => xml('sitemapindex', ['/sitemaps/core.xml', '/sitemaps/packages-2.xml']);
  assert.deepEqual(await monitor.run(), ['sitemap']);
  assert.equal(monitor.calls['/sitemaps/core.xml'], undefined);
});

test('detects a missing final sitemap shard even when the remaining numbers are contiguous', async () => {
  const monitor = fixture();
  monitor.endpoints['/api/v2/overview'] = () => Response.json({
    status: 'fresh', syncedAt: ago(1), cdnMeta: { totalPackages: 5_001, lastModified: ago(150) }
  });
  assert.deepEqual(await monitor.run(), ['sitemap']);
  assert.equal(monitor.calls['/api/v2/overview'], 1);
});
