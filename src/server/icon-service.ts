import { getCache, metric } from '@vercel/functions';
import { fetchManifestFileWithMirrors } from './manifest-fetcher.js';
import { getPackageSummaryFast } from './store.js';

const WINGET_REPO = process.env.WINGET_REPO || 'microsoft/winget-pkgs';

interface CachedIconPayload {
  miss?: boolean;
  contentType?: string;
  base64?: string;
}

export interface ResolvedIconBinary {
  bytes: Uint8Array;
  contentType: string;
}

const CURATED_PREFIX_DOMAINS: Array<[string, string]> = [
  ['microsoft.visualstudiocode', 'code.visualstudio.com'],
  ['microsoft.visualstudio.', 'visualstudio.microsoft.com'],
  ['microsoft.edge', 'microsoftedge.microsoft.com'],
  ['microsoft.teams', 'teams.microsoft.com'],
  ['microsoft.onedrive', 'onedrive.live.com'],
  ['microsoft.bing', 'bing.com'],
  ['microsoft.skype', 'skype.com'],
  ['google.androidstudio', 'developer.android.com'],
  ['google.earth', 'earth.google.com'],
  ['google.drive', 'drive.google.com'],
  ['jetbrains.', 'jetbrains.com']
];

const RESERVED_GH_OWNERS = new Set([
  'orgs',
  'topics',
  'features',
  'settings',
  'marketplace',
  'explore',
  'sponsors',
  'about',
  'pricing',
  'login',
  'join'
]);

const MULTI_PART_TLDS = [
  '.github.io',
  '.gitlab.io',
  '.pages.dev',
  '.vercel.app',
  '.netlify.app',
  '.sourceforge.io',
  '.co.uk',
  '.org.uk',
  '.com.cn',
  '.net.cn',
  '.org.cn',
  '.com.au',
  '.co.jp',
  '.co.kr',
  '.com.br',
  '.com.tw',
  '.com.hk'
];

const iconMemoryLru = new Map<string, { expiresAt: number; payload: CachedIconPayload }>();
const publisherUrlMemo = new Map<string, string>();
const inflightLookups = new Map<string, Promise<ResolvedIconBinary | null>>();

function safeMetric(name: string, value: number, attrs?: Record<string, string>): void {
  try {
    metric(name, value, attrs);
  } catch {
    // Ignore outside Vercel runtime
  }
}

function lruGet(key: string): CachedIconPayload | null {
  const hit = iconMemoryLru.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    iconMemoryLru.delete(key);
    return null;
  }
  return hit.payload;
}

function lruSet(key: string, payload: CachedIconPayload, ttlSeconds: number): void {
  if (iconMemoryLru.size >= 450) {
    const oldest = iconMemoryLru.keys().next().value;
    if (oldest) iconMemoryLru.delete(oldest);
  }
  iconMemoryLru.set(key, {
    expiresAt: Date.now() + ttlSeconds * 1000,
    payload
  });
}

async function readIconCache(key: string): Promise<CachedIconPayload | null> {
  const mem = lruGet(key);
  if (mem) return mem;
  try {
    const cache = getCache();
    const val = (await cache.get(key)) as CachedIconPayload | undefined;
    if (val && (val.miss || (val.base64 && val.contentType))) {
      lruSet(key, val, val.miss ? 1800 : 86400);
      return val;
    }
  } catch {
    // Ignore outside Vercel runtime
  }
  return null;
}

async function writeIconCache(
  key: string,
  payload: CachedIconPayload,
  ttlSeconds: number
): Promise<void> {
  lruSet(key, payload, ttlSeconds);
  try {
    const cache = getCache();
    await cache.set(key, payload, { ttl: ttlSeconds });
  } catch {
    // Ignore outside Vercel runtime
  }
}

function extractUrlsFromYamlText(raw: string): string[] {
  const urls: string[] = [];
  for (const field of ['PackageUrl', 'PublisherUrl', 'PublisherSupportUrl']) {
    const re = new RegExp(`^${field}:\\s*["']?(https?:\\/\\/[^\\s"'#]+)["']?`, 'm');
    const m = raw.match(re);
    if (m?.[1]) {
      urls.push(m[1].trim());
    }
  }
  return urls;
}

function apexDomainIfSubdomain(hostname: string): string | null {
  const lower = hostname.toLowerCase().replace(/^www\./, '');
  for (const suffix of MULTI_PART_TLDS) {
    if (lower.endsWith(suffix)) {
      return lower;
    }
  }
  const parts = lower.split('.');
  if (parts.length >= 3) {
    return parts.slice(-2).join('.');
  }
  return null;
}

async function fetchWithTimeout(url: string, timeoutMs = 3500): Promise<Response | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)' }
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveCandidateUrls(packageId: string): Promise<string[]> {
  const lowerId = packageId.toLowerCase();
  const candidates: string[] = [];

  for (const [prefix, domain] of CURATED_PREFIX_DOMAINS) {
    if (lowerId.startsWith(prefix)) {
      candidates.push(`https://${domain}`);
      break;
    }
  }

  const pkg = await getPackageSummaryFast(packageId);
  if (!pkg || !pkg.latestVersion) {
    return candidates;
  }

  const pubKey = pkg.publisher.toLowerCase();

  // 1. Try multi-mirror locale YAML (.locale.en-US.yaml -> .locale.zh-CN.yaml -> .yaml)
  for (const suffix of [
    `${pkg.id}.locale.en-US.yaml`,
    `${pkg.id}.locale.zh-CN.yaml`,
    `${pkg.id}.yaml`
  ]) {
    const yamlText = await fetchManifestFileWithMirrors(
      WINGET_REPO,
      pkg.id,
      pkg.latestVersion,
      suffix
    );
    if (yamlText) {
      const extracted = extractUrlsFromYamlText(yamlText);
      if (extracted.length > 0) {
        candidates.push(...extracted);
        publisherUrlMemo.set(pubKey, extracted[0]);
        return candidates;
      }
      break;
    }
  }

  // 2. Independent fallback: winget.run metadata API
  const dotIdx = pkg.id.indexOf('.');
  if (dotIdx > 0) {
    const pubSeg = pkg.id.slice(0, dotIdx);
    const nameSeg = pkg.id.slice(dotIdx + 1);
    const wrRes = await fetchWithTimeout(
      `https://api.winget.run/v2/packages/${encodeURIComponent(pubSeg)}/${encodeURIComponent(nameSeg)}`,
      2800
    );
    if (wrRes?.ok) {
      try {
        const json = (await wrRes.json()) as {
          Package?: {
            Latest?: {
              Homepage?: string;
              Publisher?: { Url?: string; SupportUrl?: string };
            };
          };
        };
        const latest = json.Package?.Latest;
        for (const u of [
          latest?.Homepage,
          latest?.Publisher?.Url,
          latest?.Publisher?.SupportUrl
        ]) {
          if (u && /^https?:\/\//i.test(u)) {
            candidates.push(u);
          }
        }
        if (candidates.length > 0) {
          publisherUrlMemo.set(pubKey, candidates[0]);
          return candidates;
        }
      } catch {
        // Ignore parse error
      }
    }
  }

  // 3. Sibling publisher memo
  const memoUrl = publisherUrlMemo.get(pubKey);
  if (memoUrl) {
    candidates.push(memoUrl);
  }

  return candidates;
}

async function tryFetchDomainFavicon(domain: string): Promise<ResolvedIconBinary | null> {
  // Primary: Google S2 high-res 128px favicon API (returns 404 when domain has no real icon)
  const gRes = await fetchWithTimeout(
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`,
    3000
  );
  if (gRes && gRes.status === 200) {
    const ct = gRes.headers.get('content-type') || 'image/png';
    if (ct.startsWith('image/')) {
      const bytes = new Uint8Array(await gRes.arrayBuffer());
      if (bytes.byteLength >= 150 && bytes.byteLength <= 512_000) {
        return { bytes, contentType: ct };
      }
    }
  }

  // Backup: DuckDuckGo ip3 icon service
  const dRes = await fetchWithTimeout(
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`,
    2500
  );
  if (dRes && dRes.status === 200) {
    const ct = dRes.headers.get('content-type') || 'image/x-icon';
    if (ct.startsWith('image/')) {
      const bytes = new Uint8Array(await dRes.arrayBuffer());
      if (bytes.byteLength >= 150 && bytes.byteLength <= 512_000) {
        return { bytes, contentType: ct };
      }
    }
  }

  return null;
}

async function tryFetchGitHubOwnerAvatar(owner: string): Promise<ResolvedIconBinary | null> {
  const clean = owner.replace(/[^A-Za-z0-9-]/g, '');
  if (!clean || RESERVED_GH_OWNERS.has(clean.toLowerCase())) return null;

  const res = await fetchWithTimeout(
    `https://github.com/${encodeURIComponent(clean)}.png?size=128`,
    3000
  );
  if (!res || res.status !== 200) return null;
  const ct = res.headers.get('content-type') || 'image/png';
  if (!ct.startsWith('image/')) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength < 150 || bytes.byteLength > 512_000) return null;
  return { bytes, contentType: ct };
}

async function computePackageIcon(packageId: string): Promise<ResolvedIconBinary | null> {
  const urls = await resolveCandidateUrls(packageId);
  if (urls.length === 0) return null;

  const domainsToTry: string[] = [];
  const ghOwnersToTry: string[] = [];

  for (const rawUrl of urls) {
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      if (host === 'github.com' || host === 'www.github.com') {
        const seg = parsed.pathname.split('/').filter(Boolean)[0];
        if (seg && !ghOwnersToTry.includes(seg)) {
          ghOwnersToTry.push(seg);
        }
      } else {
        if (!domainsToTry.includes(host)) {
          domainsToTry.push(host);
        }
        const apex = apexDomainIfSubdomain(host);
        if (apex && !domainsToTry.includes(apex)) {
          domainsToTry.push(apex);
        }
      }
    } catch {
      // Ignore malformed URL
    }
  }

  // Prefer official product/publisher web domain favicons first (unless domain is generic www.microsoft.com and a specific GitHub repo exists)
  const nonGenericDomains = domainsToTry.filter(
    (d) => !(ghOwnersToTry.length > 0 && (d === 'www.microsoft.com' || d === 'microsoft.com'))
  );

  for (const domain of nonGenericDomains.slice(0, 3)) {
    const icon = await tryFetchDomainFavicon(domain);
    if (icon) return icon;
  }

  for (const owner of ghOwnersToTry.slice(0, 2)) {
    const avatar = await tryFetchGitHubOwnerAvatar(owner);
    if (avatar) return avatar;
  }

  for (const domain of domainsToTry) {
    if (!nonGenericDomains.includes(domain)) {
      const icon = await tryFetchDomainFavicon(domain);
      if (icon) return icon;
    }
  }

  return null;
}

export async function resolvePackageIcon(packageId: string): Promise<ResolvedIconBinary | null> {
  const cleanId = packageId.trim().replace(/\.(?:png|ico|webp)$/i, '');
  if (!cleanId || cleanId.length > 140) return null;

  const cacheKey = `pkg-icon:v1:${cleanId.toLowerCase()}`;
  const cached = await readIconCache(cacheKey);
  if (cached) {
    if (cached.miss || !cached.base64 || !cached.contentType) {
      safeMetric('pulse.icon', 1, { outcome: 'cache_miss_hit' });
      return null;
    }
    safeMetric('pulse.icon', 1, { outcome: 'cache_hit' });
    return {
      bytes: new Uint8Array(Buffer.from(cached.base64, 'base64')),
      contentType: cached.contentType
    };
  }

  const existingPromise = inflightLookups.get(cacheKey);
  if (existingPromise) return existingPromise;

  const lookupPromise = (async () => {
    try {
      const resolved = await computePackageIcon(cleanId);
      if (!resolved) {
        await writeIconCache(cacheKey, { miss: true }, 3600);
        safeMetric('pulse.icon', 1, { outcome: 'not_found' });
        return null;
      }
      await writeIconCache(
        cacheKey,
        {
          contentType: resolved.contentType,
          base64: Buffer.from(resolved.bytes).toString('base64')
        },
        7 * 86400
      );
      safeMetric('pulse.icon', 1, { outcome: 'resolved' });
      return resolved;
    } finally {
      inflightLookups.delete(cacheKey);
    }
  })();

  inflightLookups.set(cacheKey, lookupPromise);
  return lookupPromise;
}
