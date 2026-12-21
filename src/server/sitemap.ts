import { createHash } from 'node:crypto';
import { CATALOG_CATEGORIES, catalogPath } from '../shared/catalog.js';
import { guidePaths } from '../shared/guides.js';
import { PRESET_PACKS } from '../shared/presetPacks.js';

const origin = (process.env.SITE_ORIGIN || 'https://winget.zktww.cn').replace(/\/+$/, '');
const header = '<?xml version="1.0" encoding="UTF-8"?>\n';
const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';
const childSitemaps = ['/sitemaps/core.xml', '/sitemaps/packages.xml'];
export const LEGACY_BUCKETS = 4;

export function coreSitemapPaths() {
  return ['/', '/queue', '/packages', '/pack', '/updates', ...guidePaths(),
    ...CATALOG_CATEGORIES.map(c => catalogPath(c.id)),
    ...PRESET_PACKS.map(pack => `/pack?preset=${encodeURIComponent(pack.key)}`)];
}

// Editorial changes only. A refresh of the upstream database does not revise
// every guide, install pack or package. Keep changes to individual pages explicit.
const revised = new Map<string, string>([
  ['/', '2026-12-21'],
  ...guidePaths().map(path => [path, path === '/guides' ? '2026-12-21' : '2026-12-13'] as const),
  ...PRESET_PACKS.map(pack => [`/pack?preset=${encodeURIComponent(pack.key)}`, '2026-12-10'] as const)
]);

function location(path: string) {
  const url = (origin + path).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
  return '<loc>' + url + '</loc>';
}

export function renderSitemapIndexXml() {
  return header + `<sitemapindex xmlns="${namespace}">\n` +
    childSitemaps.map(p => `  <sitemap>${location(p)}</sitemap>`).join('\n') +
    '\n</sitemapindex>';
}

function urlset(paths: string[]) {
  const body = paths.map(p => {
    const date = revised.get(p);
    return `  <url>${location(p)}${date ? `<lastmod>${date}</lastmod>` : ''}</url>`;
  }).join('\n');
  return header + `<urlset xmlns="${namespace}">\n${body}\n</urlset>`;
}

export function renderCoreSitemapXml() {
  return urlset(coreSitemapPaths());
}

// Keep already submitted URLs operational. An insertion cannot move any
// existing package between buckets, even if two CDN objects have different ages.
export function legacyBucket(id: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return 1 + ((hash >>> 0) % LEGACY_BUCKETS);
}

export function buildSitemapSnapshot(ids: string[]) {
  if (!ids.length || ids.length + coreSitemapPaths().length > 50_000 || new Set(ids).size !== ids.length) {
    throw new Error('Invalid sitemap URL count or duplicate package ID');
  }
  const paths = ids.map(id => '/p/' + encodeURIComponent(id));
  const version = createHash('sha256').update(paths.join('\n')).digest('hex').slice(0, 16);
  // A single package URL set avoids mixing independently refreshed windows.
  // Render the compatibility buckets lazily, only if requested.
  const bodies = new Map<string, string>();
  function render(file: string) {
    const cached = bodies.get(file);
    if (cached) return cached;
    let body: string;
    if (file === 'sitemap.txt') {
      body = [...coreSitemapPaths(), ...paths].map(p => origin + p).join('\n') + '\n';
    } else if (file === 'packages.xml') {
      body = urlset(paths);
    } else {
      const bucket = Number(/^packages-([1-4])\.xml$/.exec(file)?.[1]);
      if (!bucket) return null;
      body = urlset(paths.filter((_, index) => legacyBucket(ids[index]) === bucket));
    }
    bodies.set(file, body);
    return body;
  }
  return { version, count: ids.length, render };
}

export function renderRobotsTxt(): string {
  return [
    'User-agent: *',
    'Allow: /',
    '',
    '# Search, on-demand access and training crawlers',
    'User-agent: Googlebot',
    'Allow: /',
    '',
    'User-agent: Bingbot',
    'Allow: /',
    '',
    // Reduce training crawler load while retaining ChatGPT and search discovery.
    'User-agent: GPTBot',
    'Disallow: /',
    '',
    'User-agent: Reflectionbot',
    'Disallow: /',
    '',
    'User-agent: OAI-SearchBot',
    'Allow: /',
    '',
    'User-agent: ChatGPT-User',
    'Allow: /',
    '',
    'User-agent: ClaudeBot',
    'Allow: /',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    '',
    'User-agent: Google-Extended',
    'Allow: /',
    '',
    'User-agent: Applebot-Extended',
    'Allow: /',
    '',
    // Keep the small, static core map reachable even if the index cannot be fetched.
    ...[...childSitemaps, '/sitemap.xml', '/sitemap.txt'].map(path => `Sitemap: ${origin}${path}`),
    ''
  ].join('\n');
}
