import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { OverviewResponse, UnifiedSearchResponse } from '../shared/types.js';

const basicChecks = ['health', 'etaArchive', 'catalog', 'prSample', 'search'] as const;
export const fullChecks = [...basicChecks, 'packagePage', 'badge', 'staticRoutes', 'robots', 'sitemap'] as const;
export const fullCheckCount = fullChecks.length;
type CheckName = typeof fullChecks[number];

export interface ProductionCheckSummary {
  failed: string[];
  skipped: string[];
  checked: number;
  retries: number;
  requests: number;
  bytes: number;
  durationMs: number;
  warning: boolean;
}

interface Options {
  scope?: 'basic' | 'full';
  signal?: AbortSignal;
  retry?: boolean;
  fetchImpl?: typeof fetch;
  clock?: () => number;
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  report?: (line: string) => void;
}

type RequestPage = (path: string, types?: string[]) => Promise<{ headers: Headers; body: string }>;
interface Health { ok: boolean; service: string; version: string }
interface Archive { ok: boolean; status: string; sampledAt: string; samples: number }

const origin = 'https://winget.zktww.cn';
const source = 'https://cdn.winget.microsoft.com/cache/source2.msix';
const minute = 60_000;
const corePath = '/sitemaps/core.xml';
const packagePath = '/sitemaps/packages.xml';
const legacyPaths = [1, 2, 3, 4].map(i => `/sitemaps/packages-${i}.xml`);

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function timestamp(value: string | null, label: string, now: number) {
  const time = Date.parse(value ?? '');
  check(Number.isFinite(time) && time <= now + 2 * minute, `Invalid or future ${label}`);
  return time;
}

function pathsOf(urls: string[], file: string) {
  check(urls.length && new Set(urls).size === urls.length, `${file}: missing or duplicate sitemap locations`);
  check(urls.every(url => url.startsWith(origin + '/')), `${file}: unexpected sitemap host`);
  return urls.map(url => url.slice(origin.length));
}

function locations(xml: string, root: 'sitemapindex' | 'urlset', file: string) {
  // Check the exact XML dialect we publish. A list of valid-looking loc tags
  // inside the wrong namespace, a broken wrapper or an HTML fallback is unusable.
  const open = '<' + root + ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
  const close = '</' + root + '>';
  const document = xml.replace(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*/, '').trim();
  check(document.startsWith(open) && document.endsWith(close), file + ': invalid ' + root + ' or namespace');
  const body = document.slice(open.length, -close.length);
  const item = root === 'sitemapindex' ? /<sitemap>\s*<loc>([^<]+)<\/loc>\s*<\/sitemap>/g
    : /<url>\s*<loc>([^<]+)<\/loc>\s*(?:<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>\s*)?<\/url>/g;
  const urls: string[] = [];
  const remainder = body.replace(item, (_, loc) => {
    check(!/&(?!amp;|#39;|apos;)/.test(loc), file + ': invalid entity in loc');
    urls.push(loc.replaceAll('&#39;', "'").replaceAll('&apos;', "'").replaceAll('&amp;', '&'));
    return '';
  });
  check(!remainder.trim(), file + ': malformed sitemap entry');
  return pathsOf(urls, file);
}

function comparePaths(expected: string[], actual: string[], file: string) {
  const found = new Set(actual);
  const missing = expected.filter(path => !found.has(path)).length;
  const extra = found.size - expected.length + missing;
  const duplicates = actual.length - found.size;
  check(!missing && !extra && !duplicates,
    `${file}: ${missing} missing, ${extra} unexpected, ${duplicates} duplicate URLs`);
}

// Keep accounting accurate if one of several parallel fetches fails early.
function unwrap<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

async function checkSitemaps(request: RequestPage, now: number, expectedCore: string[], parallel?: Promise<unknown>) {
  const xmlTypes = ['application/xml', 'text/xml'];
  const targets = [corePath, packagePath, '/sitemap.txt', ...legacyPaths];
  // Always request a fixed list. Never follow links or shard numbers from a response.
  for (const suffix of ['', '?audit=' + now]) {
    // Before a forced audit, let unrelated in-flight probes finish too.
    if (suffix) await parallel;
    const index = await request('/sitemap.xml' + suffix, xmlTypes);
    comparePaths([corePath, packagePath], locations(index.body, 'sitemapindex', '/sitemap.xml'), '/sitemap.xml');
    const readTarget = async (path: string) => {
      const isText = path === '/sitemap.txt';
      const response = await request(path + suffix, isText ? ['text/plain'] : xmlTypes);
      const { body } = response;
      const paths = isText ? pathsOf(body.trimEnd().split(/\r?\n/), path) : locations(body, 'urlset', path);
      const version = response.headers.get('X-Pulse-Catalog');
      const count = response.headers.get('X-Pulse-Packages');
      if (path !== corePath) {
        check(/^[a-f0-9]{16}$/.test(version ?? '') && /^[1-9]\d*$/.test(count ?? '') && Number(count) <= 50_000,
          `${path}: invalid or missing catalog metadata`);
      }
      return { path, version, total: Number(count), paths };
    };
    // Pass 1 reads cached CDN files concurrently; ?audit= rechecks sequentially so
    // uncached origin requests reuse one warm instance instead of fanning out to cold ones.
    let pages;
    if (!suffix) {
      pages = (await Promise.allSettled(targets.map(readTarget))).map(unwrap);
    } else {
      const sequential = [];
      for (const path of targets) sequential.push(await readTarget(path));
      pages = sequential;
    }
    const [core, ...files] = pages;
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
  throw new Error('Sitemap catalog unavailable');
}

// Count all attempted requests and the decoded (uncompressed) bytes of fully
// consumed bodies. HEAD metadata, headers and discarded error bodies do not count.
function requester(fetchImpl: typeof fetch, usage: { requests: number; bytes: number }, signal?: AbortSignal): RequestPage {
  return async (path, types = []) => {
    signal?.throwIfAborted();
    const head = path === source;
    const timeout = AbortSignal.timeout(15_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    usage.requests++;
    const response = await fetchImpl(head ? source : origin + path, {
      method: head ? 'HEAD' : 'GET',
      headers: { 'User-Agent': 'WinGet-Pulse-Health/1.0 (undici)' },
      signal: deadline,
      redirect: 'error'
    });
    const { headers } = response;
    try {
      check(response.status === 200, `${path} HTTP ${response.status}`);
      if (head) return { headers, body: '' };
      const contentType = headers.get('content-type') ?? '';
      const type = contentType.split(';')[0].trim().toLowerCase();
      check(types.includes(type), `${path} returned ${type || 'no content type'}`);
      const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1];
      check(!charset || /^utf-?8$/i.test(charset), path + ': expected UTF-8');
      const bytes = await response.arrayBuffer();
      usage.bytes += bytes.byteLength;
      deadline.throwIfAborted();
      try {
        return { headers, body: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
      } catch {
        throw new Error(path + ': invalid UTF-8');
      }
    } finally {
      if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
    }
  };
}

// A run shares a single overview snapshot. A retry requests a fresh origin check.
function probes(request: RequestPage, now: number, attempt: number, expectedCore: string[]) {
  const json = async <T>(path: string): Promise<T> => JSON.parse((await request(path, ['application/json'])).body);
  let release: Promise<Health> | undefined;
  const health = () => release ??= json<Health>('/api/health');
  // The new workflow can run before Vercel promotes the matching deployment.
  const currentRelease = async () => (await health()).version !== '3.4.1';
  let snapshot: Promise<OverviewResponse> | undefined;
  const overview = () => snapshot ??= json<OverviewResponse>(attempt > 1 ? '/api/v2/overview?refresh=1' : '/api/v2/overview');

  return {
    async health() {
      const data = await health();
      check(data.ok && data.service === 'winget-pulse' && data.version, 'Unexpected health payload');
      return { version: data.version };
    },
    async etaArchive() {
      const { ok, status, sampledAt, samples } = await json<Archive>('/api/health/eta');
      const age = now - timestamp(sampledAt, 'ETA sampledAt', now);
      check(ok === true && Number.isSafeInteger(samples) && samples > 0 &&
        ['fresh', 'warning'].includes(status) && age < 48 * 60 * minute, 'Missing or overdue ETA archive');
      const warning = age >= 36 * 60 * minute || status === 'warning';
      return { samples, sampledAt, ageSeconds: Math.max(0, Math.round(age / 1000)), warning };
    },
    async catalog() {
      const [snapshot, meta] = await Promise.allSettled([overview(), request(source)]);
      const { cdnMeta } = unwrap(snapshot);
      const upstream = unwrap(meta);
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
      const data = await json<UnifiedSearchResponse>('/api/search?q=python%203.12&local=1&lang=zh&limit=1');
      const item = data.packages?.[0];
      check(item?.id === 'Python.Python.3.12' && item.latestVersion?.startsWith('3.12.'), 'Wrong Python branch');
      return { package: item.id, version: item.latestVersion };
    },
    async packagePage() {
      const path = '/p/Git.Git';
      const page = await request(path, ['text/html']);
      const html = page.body;
      check(/<h1\b[^>]*>[^<]*Git/i.test(html) &&
        /<script[^>]*type="application\/ld\+json"[^>]*>[^<]*"@type"\s*:\s*"SoftwareApplication"/i.test(html),
        'Missing package SSR or JSON-LD');
      check(html.includes(`rel="canonical" href="${origin + path}"`), 'Incorrect package canonical URL');
      check(!/<meta[^>]*\bnoindex\b/i.test(html) && !/noindex/i.test(page.headers.get('x-robots-tag') ?? ''), 'Package noindex');
      return { path };
    },
    async badge() {
      const svg = (await request('/badge/pkg/Git.Git.svg', ['image/svg+xml'])).body;
      check(/<svg\b/.test(svg) && /<title>winget Git\.Git: v\d/.test(svg) && svg.trimEnd().endsWith('</svg>'),
        'Missing Git version badge');
      return { package: 'Git.Git' };
    },
    async staticRoutes() {
      if (!await currentRelease()) return { skipped: 'pre-3.4.2 deployment' };
      const paths = [['/packages?publisher=Git', 'zh-CN'], ['/pack?ids=Git.Git&lang=en', 'en']];
      for (const [path, lang] of paths) {
        const [page] = path.slice(1).split('?');
        const html = (await request(path, ['text/html'])).body;
        check(html.includes(`<html lang="${lang}"`) && html.includes(`data-pulse-shell="${page}"`) &&
          html.includes('name="robots" content="noindex, follow"') &&
          /<script\b[^>]*\bsrc="\/assets\/app\.[\w-]+\.js"/.test(html), path + ': missing static noindex shell');
      }
      const curated = '/pack?preset=ai-local';
      const html = (await request(curated, ['text/html'])).body;
      check(html.includes(`rel="canonical" href="${origin + curated}"`) &&
        !html.includes('data-pulse-shell=') && !/<meta[^>]*\bnoindex\b/i.test(html),
        curated + ': expected indexable setup pack');
      return { paths: [...paths.map(([path]) => path), curated] };
    },
    async robots() {
      const file = '/robots.txt';
      const rules = (await request(file, ['text/plain'])).body.replace(/#.*/g, '');
      const google = rules.split(/^user-agent:[ \t]*/im).filter(group => /^Googlebot[ \t]*$/im.test(group)).join('\n');
      check(/^allow:[ \t]*\/[ \t]*$/im.test(google) && !/^disallow:[ \t]*\S/im.test(google),
        file + ': expected unrestricted Googlebot access');
      const maps = Array.from(rules.matchAll(/^sitemap:[ \t]*(\S+)[ \t]*$/gim), m => m[1]);
      const expected = ['/sitemap.xml', '/sitemap.txt'];
      if (await currentRelease()) expected.push(corePath, packagePath);
      for (const path of expected) check(maps.includes(origin + path), file + ': missing ' + path);
      return { sitemaps: maps.length };
    },
    sitemap: (parallel?: Promise<unknown>) => checkSitemaps(request, now, expectedCore, parallel)
  };
}

type CoreSources = Pick<typeof import('../shared/catalog.js'), 'CATALOG_CATEGORIES' | 'catalogPath'>
  & Pick<typeof import('../shared/guides.js'), 'guidePaths'>
  & Pick<typeof import('../shared/presetPacks.js'), 'PRESET_PACKS'>;

// The dependency-free Node CLI imports .ts files; the deployed server imports
// .js modules. Resolve only the sitemap inputs at these two entry points.
export function createProductionRunner({ CATALOG_CATEGORIES, catalogPath, guidePaths, PRESET_PACKS }: CoreSources) {
  const expectedCore = [
    '/', '/queue', '/packages', '/pack', '/updates', ...guidePaths(),
    ...CATALOG_CATEGORIES.map(c => catalogPath(c.id)),
    ...PRESET_PACKS.map(pack => '/pack?preset=' + encodeURIComponent(pack.key))
  ];
  return (options: Options = {}) => run(expectedCore, options);
}

async function run(expectedCore: string[], {
  scope = 'full', retry = false, signal, fetchImpl = fetch, clock = Date.now,
  pause = (ms, signal) => wait(ms, undefined, { signal }), report
}: Options): Promise<ProductionCheckSummary> {
  const started = performance.now();
  const names = scope === 'basic' ? basicChecks : fullChecks;
  const usage = { requests: 0, bytes: 0 };
  const request = requester(fetchImpl, usage, signal);
  const skipped: CheckName[] = [];
  let pending: readonly CheckName[] = names;
  let retries = 0;
  let warning = false;
  for (let attempt = 1; attempt <= (retry ? 2 : 1); attempt++) {
    if (attempt > 1) {
      if (signal?.aborted) break;
      try {
        await pause(minute, signal);
      } catch (err) {
        if (signal?.aborted) break;
        throw err;
      }
      if (signal?.aborted) break;
      retries = pending.length;
    }
    const checks = probes(request, clock(), attempt, expectedCore);
    const runCheck = async (name: CheckName, parallel?: Promise<unknown>) => {
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      try {
        const metrics = await checks[name](parallel);
        signal?.throwIfAborted();
        return { name, attempt, ok: true, ms: elapsed(), ...metrics };
      } catch (err) {
        const error = err instanceof Error ? err.message : 'Request failed';
        const cause = err instanceof Error ? err.cause : undefined;
        const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
        return { name, attempt, ok: false, ms: elapsed(), error, code };
      }
    };
    const parallel = Promise.all(pending.filter(name => name !== 'sitemap').map(name => runCheck(name)));
    const sitemap = pending.includes('sitemap') ? runCheck('sitemap', parallel) : null;
    const results = await parallel;
    if (sitemap) results.push(await sitemap);
    for (const result of results) {
      if ('skipped' in result && result.skipped) skipped.push(result.name);
      if ('warning' in result && result.warning) warning = true;
      report?.(JSON.stringify(result));
    }
    pending = results.filter(result => !result.ok).map(result => result.name);
    if (!pending.length) break;
  }
  return { failed: [...pending], skipped, checked: names.length - skipped.length, retries,
    ...usage, durationMs: Math.round(performance.now() - started), warning };
}
