import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { CATALOG_CATEGORIES, catalogPath } from '../src/shared/catalog.ts';
import { guidePaths } from '../src/shared/guides.ts';
import { PRESET_PACKS } from '../src/shared/presetPacks.ts';

const origin = 'https://winget.zktww.cn';
const source = 'https://cdn.winget.microsoft.com/cache/source2.msix';
const minute = 60_000;
const corePath = '/sitemaps/core.xml';
const packagePath = '/sitemaps/packages.xml';
const legacyPaths = [1, 2, 3, 4].map(i => `/sitemaps/packages-${i}.xml`);
const expectedCore = [
  '/', '/queue', '/packages', '/pack', '/updates', ...guidePaths(),
  ...CATALOG_CATEGORIES.map(c => catalogPath(c.id)),
  ...PRESET_PACKS.map(pack => '/pack?preset=' + encodeURIComponent(pack.key))
];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function timestamp(value, label, now) {
  const time = Date.parse(value);
  check(Number.isFinite(time) && time <= now + 2 * minute, `Invalid or future ${label}`);
  return time;
}

function pathsOf(urls, file) {
  check(urls.length && new Set(urls).size === urls.length, `${file}: missing or duplicate sitemap locations`);
  check(urls.every(url => url.startsWith(origin + '/')), `${file}: unexpected sitemap host`);
  return urls.map(url => url.slice(origin.length));
}

async function utf8(response, file) {
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(response.headers.get('content-type'))?.[1];
  check(!charset || /^utf-?8$/i.test(charset), file + ': expected UTF-8');
  const bytes = await response.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(file + ': invalid UTF-8');
  }
}

function locations(xml, root, file) {
  // Check the exact XML dialect we publish. A list of valid-looking loc tags
  // inside the wrong namespace, a broken wrapper or an HTML fallback is unusable.
  const open = '<' + root + ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
  const close = '</' + root + '>';
  const document = xml.replace(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*/, '').trim();
  check(document.startsWith(open) && document.endsWith(close), file + ': invalid ' + root + ' or namespace');
  const body = document.slice(open.length, -close.length);
  const item = root === 'sitemapindex' ? /<sitemap>\s*<loc>([^<]+)<\/loc>\s*<\/sitemap>/g
    : /<url>\s*<loc>([^<]+)<\/loc>\s*(?:<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>\s*)?<\/url>/g;
  const urls = [];
  const remainder = body.replace(item, (_, loc) => {
    check(!/&(?!amp;|#39;|apos;)/.test(loc), file + ': invalid entity in loc');
    urls.push(loc.replaceAll('&#39;', "'").replaceAll('&apos;', "'").replaceAll('&amp;', '&'));
    return '';
  });
  check(!remainder.trim(), file + ': malformed sitemap entry');
  return pathsOf(urls, file);
}

function comparePaths(expected, actual, file) {
  const found = new Set(actual);
  const missing = expected.filter(path => !found.has(path)).length;
  const extra = found.size - expected.length + missing;
  const duplicates = actual.length - found.size;
  check(!missing && !extra && !duplicates,
    `${file}: ${missing} missing, ${extra} unexpected, ${duplicates} duplicate URLs`);
}

async function checkSitemaps(request, now) {
  const xmlTypes = ['application/xml', 'text/xml'];
  const targets = [corePath, packagePath, '/sitemap.txt', ...legacyPaths];
  // Always request a fixed list. Never follow links or shard numbers from a response.
  for (const suffix of ['', '?audit=' + now]) {
    const index = await request('/sitemap.xml' + suffix, xmlTypes);
    comparePaths([corePath, packagePath], locations(await utf8(index, '/sitemap.xml'), 'sitemapindex', '/sitemap.xml'), '/sitemap.xml');
    const readTarget = async path => {
      const isText = path === '/sitemap.txt';
      const response = await request(path + suffix, isText ? ['text/plain'] : xmlTypes);
      const body = await utf8(response, path);
      const paths = isText ? pathsOf(body.trimEnd().split(/\r?\n/), path) : locations(body, 'urlset', path);
      const version = response.headers.get('X-Pulse-Catalog');
      const count = response.headers.get('X-Pulse-Packages');
      if (path !== corePath) {
        check(/^[a-f0-9]{16}$/.test(version) && /^[1-9]\d*$/.test(count) && Number(count) <= 50_000,
          `${path}: invalid or missing catalog metadata`);
      }
      return { path, version, total: Number(count), paths };
    };
    // Pass 1 reads cached CDN files concurrently; ?audit= rechecks sequentially so
    // uncached origin requests reuse one warm instance instead of fanning out to cold ones.
    let core, files;
    if (!suffix) {
      [core, ...files] = await Promise.all(targets.map(readTarget));
    } else {
      const sequential = [];
      for (const path of targets) sequential.push(await readTarget(path));
      [core, ...files] = sequential;
    }
    comparePaths(expectedCore, core.paths, corePath);

    // CDN entries expire independently. Re-read all files together once on skew.
    // The overview is a separate snapshot and may legitimately differ.
    const [packages, text, ...legacy] = files;
    if (files.some(file => file.version !== packages.version)) {
      if (!suffix) continue;
      throw new Error('Mixed sitemap catalog versions after recheck: ' +
        files.map(file => file.path + '=' + file.version).join(', '));
    }
    check(files.every(file => file.total === packages.total), 'Inconsistent X-Pulse-Packages for one catalog');
    check(packages.paths.length === packages.total && packages.paths.every(path => /^\/p\/[^/?#\s]+$/.test(path)),
      `${packagePath}: wrong package count or path`);
    check(core.paths.length + packages.total <= 50_000, 'Text sitemap exceeds the URL limit');
    const digest = createHash('sha256').update(packages.paths.join('\n')).digest('hex').slice(0, 16);
    check(digest === packages.version, 'Package XML does not match X-Pulse-Catalog');
    comparePaths([...core.paths, ...packages.paths], text.paths, text.path);
    comparePaths(packages.paths, legacy.flatMap(file => file.paths), 'Legacy package sitemaps');
    return { coreUrls: core.paths.length, packages: packages.total, legacyShards: legacy.length,
      catalog: packages.version, rechecked: !!suffix };
  }
}

// A run shares a single overview snapshot. A retry requests a fresh origin check.
function probes(fetchImpl, now, attempt = 1) {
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
  let release;
  const health = () => release ??= json('/api/health');
  // The new workflow can run before Vercel promotes the matching deployment.
  const currentRelease = async () => (await health()).version !== '3.4.1';
  let snapshot;
  const overview = () => snapshot ??= json(attempt > 1 ? '/api/v2/overview?refresh=1' : '/api/v2/overview');

  return {
    async health() {
      const data = await health();
      check(data.ok && data.service === 'winget-pulse' && data.version, 'Unexpected health payload');
      return { version: data.version };
    },
    async etaArchive() {
      const { ok, status, sampledAt, samples } = await json('/api/health/eta');
      const age = now - timestamp(sampledAt, 'ETA sampledAt', now);
      check(ok === true && Number.isSafeInteger(samples) && samples > 0 &&
        ['fresh', 'warning'].includes(status) && age < 48 * 60 * minute, 'Missing or overdue ETA archive');
      const warning = age >= 36 * 60 * minute || status === 'warning';
      return { samples, sampledAt, ageSeconds: Math.max(0, Math.round(age / 1000)), warning };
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
    async staticRoutes() {
      if (!await currentRelease()) return { skipped: 'pre-3.4.2 deployment' };
      const paths = [['/packages?publisher=Git', 'zh-CN'], ['/pack?ids=Git.Git&lang=en', 'en']];
      for (const [path, lang] of paths) {
        const [page] = path.slice(1).split('?');
        const html = await (await request(path, ['text/html'])).text();
        check(html.includes(`<html lang="${lang}"`) && html.includes(`data-pulse-shell="${page}"`) &&
          html.includes('name="robots" content="noindex, follow"') &&
          /<script\b[^>]*\bsrc="\/assets\/app\.[\w-]+\.js"/.test(html), path + ': missing static noindex shell');
      }
      const curated = '/pack?preset=ai-local';
      const html = await (await request(curated, ['text/html'])).text();
      check(html.includes(`rel="canonical" href="${origin + curated}"`) &&
        !html.includes('data-pulse-shell=') && !/<meta[^>]*\bnoindex\b/i.test(html),
        curated + ': expected indexable setup pack');
      return { paths: [...paths.map(([path]) => path), curated] };
    },
    async robots() {
      const file = '/robots.txt';
      const rules = (await utf8(await request(file, ['text/plain']), file)).replace(/#.*/g, '');
      const google = rules.split(/^user-agent:[ \t]*/im).filter(group => /^Googlebot[ \t]*$/im.test(group)).join('\n');
      check(/^allow:[ \t]*\/[ \t]*$/im.test(google) && !/^disallow:[ \t]*\S/im.test(google),
        file + ': expected unrestricted Googlebot access');
      const maps = Array.from(rules.matchAll(/^sitemap:[ \t]*(\S+)[ \t]*$/gim), m => m[1]);
      const expected = ['/sitemap.xml', '/sitemap.txt'];
      if (await currentRelease()) expected.push(corePath, packagePath);
      for (const path of expected) check(maps.includes(origin + path), file + ': missing ' + path);
      return { sitemaps: maps.length };
    },
    sitemap: () => checkSitemaps(request, now)
  };
}

export async function checkProduction({
  fetchImpl = fetch, retry = false, pause = wait, clock = Date.now, report = console.log
} = {}) {
  let pending;
  for (let attempt = 1; attempt <= (retry ? 2 : 1); attempt++) {
    const checks = probes(fetchImpl, clock(), attempt);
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
  const failed = await checkProduction({
    retry: process.argv.includes('--retry'),
    report(line) {
      console.log(line);
      const result = JSON.parse(line);
      if (result.name === 'etaArchive' && result.warning) {
        console.warn('::warning::ETA archive is at least 36 hours old. Check the daily observation workflow.');
      }
    }
  });
  if (failed.includes('etaArchive')) {
    console.error('::error::ETA archive is missing, invalid or overdue. Check eta-daily.yml and the last successful artifact.');
  }
  if (failed.length) process.exitCode = 1;
}
