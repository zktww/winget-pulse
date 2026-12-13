import { setTimeout as wait } from 'node:timers/promises';

const origin = 'https://winget.zktww.cn';
const source = 'https://cdn.winget.microsoft.com/cache/source2.msix';
const minute = 60_000;
const shardSize = 5_000;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function timestamp(value, label, now) {
  const time = Date.parse(value);
  check(Number.isFinite(time) && time <= now + 2 * minute, `Invalid or future ${label}`);
  return time;
}

function locations(xml, root) {
  check(xml.includes('<' + root + ' ') && xml.trimEnd().endsWith('</' + root + '>'), `Missing ${root}`);
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  check(urls.length && new Set(urls).size === urls.length, 'Missing or duplicate sitemap locations');
  check(urls.every(url => url.startsWith(origin + '/')), 'Unexpected sitemap host');
  return urls.map(url => url.slice(origin.length));
}

// A run shares a single overview snapshot. A retry reads a new one only if needed.
function probes(fetchImpl, now) {
  async function request(path, types) {
    const head = path === source;
    const response = await fetchImpl(head ? source : origin + path, {
      method: head ? 'HEAD' : 'GET',
      headers: { 'User-Agent': 'WinGet-Pulse-Health/1.0 (undici)' },
      signal: AbortSignal.timeout(15_000),
      redirect: 'error'
    });
    check(response.status === 200, `${path} HTTP ${response.status}`);
    if (!head) {
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      check(types.includes(type), `${path} returned ${type ?? 'no content type'}`);
    }
    return response;
  }
  const json = async path => (await request(path, ['application/json'])).json();
  const xml = async path => (await request(path, ['application/xml', 'text/xml'])).text();
  let snapshot;
  const overview = () => snapshot ??= json('/api/v2/overview');

  return {
    async health() {
      const data = await json('/api/health');
      check(data.ok && data.service === 'winget-pulse' && data.version, 'Unexpected health payload');
      return { version: data.version };
    },
    async catalog() {
      const [{ cdnMeta }, upstream] = await Promise.all([overview(), request(source)]);
      check(Number.isInteger(cdnMeta?.totalPackages) && cdnMeta.totalPackages > 0, 'Empty catalog');
      const local = timestamp(cdnMeta.lastModified, 'catalog timestamp', now);
      const microsoft = timestamp(upstream.headers.get('last-modified'), 'Microsoft Last-Modified', now);
      // An unchanged Microsoft index can legitimately be several hours old.
      const lag = Math.max(0, microsoft - local);
      check(lag <= 60 * minute, `Catalog trails Microsoft by ${Math.round(lag / minute)} minutes (limit 60)`);
      return { packages: cdnMeta.totalPackages, sourceVersion: cdnMeta.sourceVersion, lagSeconds: lag / 1000 };
    },
    async prSample() {
      const { status, syncedAt } = await overview();
      check(['fresh', 'partial', 'stale'].includes(status), 'Invalid PR snapshot status');
      const age = Math.max(0, now - timestamp(syncedAt, 'PR syncedAt', now));
      check(age <= 20 * minute, `PR snapshot age ${Math.round(age / minute)} minutes (limit 20)`);
      return { status, ageSeconds: Math.round(age / 1000) };
    },
    async search() {
      const data = await json('/api/search?q=python%203.12&local=1&lang=zh&limit=1');
      const item = data.packages?.[0];
      check(item?.id === 'Python.Python.3.12' && item.latestVersion?.startsWith('3.12.'), 'Wrong Python branch');
      return { package: item.id, version: item.latestVersion };
    },
    async packagePage() {
      const path = '/p/Git.Git';
      const page = await request(path, ['text/html']);
      const html = await page.text();
      check(/<h1\b[^>]*>[^<]*Git/i.test(html) &&
        /<script[^>]*type="application\/ld\+json"[^>]*>[^<]*"@type"\s*:\s*"SoftwareApplication"/i.test(html),
        'Missing package SSR or JSON-LD');
      check(html.includes(`rel="canonical" href="${origin + path}"`), 'Incorrect package canonical URL');
      check(!/<meta[^>]*\bnoindex\b/i.test(html) && !/noindex/i.test(page.headers.get('x-robots-tag')), 'Package noindex');
      return { path };
    },
    async badge() {
      const svg = await (await request('/badge/pkg/Git.Git.svg', ['image/svg+xml'])).text();
      check(/<svg\b/.test(svg) && /<title>winget Git\.Git: v\d/.test(svg) && svg.trimEnd().endsWith('</svg>'),
        'Missing Git version badge');
      return { package: 'Git.Git' };
    },
    async sitemap() {
      // An unavailable overview has its own failed checks. Still inspect the XML.
      const [index, meta] = await Promise.all([xml('/sitemap.xml'), overview().catch(() => null)]);
      const paths = locations(index, 'sitemapindex');
      const shardCount = paths.length - 1;
      const total = meta?.cdnMeta?.totalPackages;
      if (Number.isInteger(total) && total > 0) {
        check(shardCount === Math.ceil(total / shardSize), `Found ${shardCount} shards for ${total} packages`);
      }
      const shards = Array.from({ length: shardCount }, (_, i) => `/sitemaps/packages-${i + 1}.xml`);
      check(shardCount > 0 && paths.includes('/sitemaps/core.xml') && shards.every(path => paths.includes(path)),
        'Missing or non-contiguous sitemap shards');
      // Sample a different package shard each hour. Never request a URL supplied by XML.
      const shard = shards[Math.floor(now / (60 * minute)) % shardCount];
      const [coreXml, packageXml] = await Promise.all([xml('/sitemaps/core.xml'), xml(shard)]);
      const core = locations(coreXml, 'urlset');
      const packages = locations(packageXml, 'urlset');
      check(['/', '/queue', '/packages', '/pack'].every(path => core.includes(path)), 'Missing core sitemap routes');
      check(packages.length <= shardSize && (shard === shards.at(-1) || packages.length === shardSize)
        && packages.every(path => /^\/p\/[^/?#]+$/.test(path)), 'Incorrect package shard contents');
      return { shardCount, coreUrls: core.length, shard, sampledUrls: packages.length };
    }
  };
}

export async function checkProduction({
  fetchImpl = fetch, retry = false, pause = wait, clock = Date.now, report = console.log
} = {}) {
  let pending;
  for (let attempt = 1; attempt <= (retry ? 2 : 1); attempt++) {
    const checks = probes(fetchImpl, clock());
    const results = await Promise.all((pending ?? Object.keys(checks)).map(async name => {
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      try {
        const metrics = await checks[name]();
        return { name, attempt, ok: true, ms: elapsed(), ...metrics };
      } catch (err) {
        return { name, attempt, ok: false, ms: elapsed(), error: err.message, code: err.cause?.code };
      }
    }));
    for (const result of results) report(JSON.stringify(result));
    pending = results.filter(result => !result.ok).map(result => result.name);
    if (!pending.length) break;
    if (attempt === 1 && retry) await pause(minute);
  }
  return pending;
}

if (import.meta.main) {
  const failed = await checkProduction({ retry: process.argv.includes('--retry') });
  if (failed.length) process.exitCode = 1;
}
