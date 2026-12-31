import { getCache, metric } from '@vercel/functions';
import { getGitHubProxy, githubTimeout } from './github/client.js';
import { fetchManifestFileWithMirrors } from './manifest-fetcher.js';
import { getPackageSummaryFast, getPendingPackageIconHint } from './store.js';

const WINGET_REPO = process.env.WINGET_REPO || 'microsoft/winget-pkgs';

interface CachedIconPayload {
  miss?: boolean;
  pendingCatalog?: boolean;
  contentType?: string;
  base64?: string;
}

export interface ResolvedIconBinary {
  bytes: Uint8Array;
  contentType: string;
}

export interface IconLookupResult {
  icon: ResolvedIconBinary | null;
  pendingCatalog: boolean;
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

const NON_LOCALE_TOKENS = new Set([
  'app',
  'arm',
  'beta',
  'canary',
  'cli',
  'core',
  'dev',
  'doc',
  'esr',
  'exe',
  'ext',
  'free',
  'git',
  'gui',
  'ide',
  'insiders',
  'jdk',
  'jre',
  'lite',
  'lts',
  'mcp',
  'mini',
  'msi',
  'net',
  'next',
  'oss',
  'plus',
  'pro',
  'sdk',
  'sql',
  'ssh',
  'std',
  'usb',
  'vim',
  'vpn',
  'web',
  'win',
  'wsl',
  'x64',
  'x86',
  'zip'
]);

const iconMemoryLru = new Map<string, { expiresAt: number; payload: CachedIconPayload }>();
const publisherUrlMemo = new Map<string, string>();

function setPublisherUrlMemo(pubKey: string, url: string): void {
  if (publisherUrlMemo.size >= 500) {
    const oldest = publisherUrlMemo.keys().next().value;
    if (oldest) publisherUrlMemo.delete(oldest);
  }
  publisherUrlMemo.set(pubKey, url);
}

/**
 * Collapses localized sibling packages (e.g. `Mozilla.Thunderbird.nb-NO` -> `Mozilla.Thunderbird`)
 * so 60+ language variants share a single cached product icon instead of fanning out 60 cold fetches.
 */
export function normalizeIconBasePackageId(packageId: string): string {
  const parts = packageId.split('.');
  if (parts.length < 3) return packageId;
  const tail = parts[parts.length - 1];
  const lowerTail = tail.toLowerCase();
  if (NON_LOCALE_TOKENS.has(lowerTail)) return packageId;
  if (/^[a-z]{2,3}-[a-z]{2,4}(?:-[a-z]{2,4})?$/i.test(tail)) {
    return parts.slice(0, -1).join('.');
  }
  if (/^[a-z]{2}$/i.test(tail) && !/^(?:go|js|py|qt|ui|ux|vm|xr)$/i.test(tail)) {
    return parts.slice(0, -1).join('.');
  }
  return packageId;
}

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
      lruSet(key, val, val.miss ? (val.pendingCatalog ? 300 : 1800) : 86400);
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

async function fetchWithTimeout(
  url: string,
  timeoutMs = 3500,
  extraHeaders?: Record<string, string>
): Promise<Response | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)',
        ...extraHeaders
      }
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isHumanGitHubOwner(handle: string | null | undefined): handle is string {
  if (!handle) return false;
  const lower = handle.toLowerCase();
  if (lower === 'ghost' || lower.endsWith('[bot]') || lower.endsWith('-bot') || RESERVED_GH_OWNERS.has(lower)) {
    return false;
  }
  return /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(handle);
}

async function resolveCandidateUrls(packageId: string): Promise<{
  candidates: string[];
  inCatalog: boolean;
}> {
  const lowerId = packageId.toLowerCase();
  const candidates: string[] = [];

  for (const [prefix, domain] of CURATED_PREFIX_DOMAINS) {
    if (lowerId.startsWith(prefix)) {
      candidates.push(`https://${domain}`);
      break;
    }
  }

  const pkg = await getPackageSummaryFast(packageId);
  const inCatalog = Boolean(pkg?.latestVersion);
  const hint = inCatalog ? null : await getPendingPackageIconHint(packageId);
  const targetId = pkg?.id ?? hint?.id ?? null;
  const targetVersion = pkg?.latestVersion ?? (hint?.merged ? hint.targetVersion : null);
  const publisher = pkg?.publisher ?? hint?.publisher ?? null;

  if (!targetId || !publisher) {
    return { candidates, inCatalog };
  }

  const pubKey = publisher.toLowerCase();

  // 1. Check sibling publisher memo immediately before external YAML/API round-trips
  const existingMemoUrl = publisherUrlMemo.get(pubKey);

  // 2. Try primary locale YAML + single-file YAML concurrently (works for both catalog packages and merged PRs awaiting source2.msix)
  if (targetVersion) {
    const [enYaml, singleYaml] = await Promise.all([
      fetchManifestFileWithMirrors(
        WINGET_REPO,
        targetId,
        targetVersion,
        `${targetId}.locale.en-US.yaml`
      ),
      fetchManifestFileWithMirrors(WINGET_REPO, targetId, targetVersion, `${targetId}.yaml`)
    ]);
    const yamlText =
      enYaml ??
      singleYaml ??
      (await fetchManifestFileWithMirrors(
        WINGET_REPO,
        targetId,
        targetVersion,
        `${targetId}.locale.zh-CN.yaml`
      ));

    if (yamlText) {
      const extracted = extractUrlsFromYamlText(yamlText);
      if (extracted.length > 0) {
        candidates.push(...extracted);
        setPublisherUrlMemo(pubKey, extracted[0]);
        return { candidates, inCatalog };
      }
    }
  }

  if (existingMemoUrl) {
    candidates.push(existingMemoUrl);
    return { candidates, inCatalog };
  }

  // 3. Independent fallback: winget.run metadata API (catalog packages only)
  if (inCatalog) {
    const dotIdx = targetId.indexOf('.');
    if (dotIdx > 0) {
      const pubSeg = targetId.slice(0, dotIdx);
      const nameSeg = targetId.slice(dotIdx + 1);
      const wrRes = await fetchWithTimeout(
        `https://api.winget.run/v2/packages/${encodeURIComponent(pubSeg)}/${encodeURIComponent(nameSeg)}`,
        2200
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
            setPublisherUrlMemo(pubKey, candidates[0]);
            return { candidates, inCatalog };
          }
        } catch {
          // Ignore parse error
        }
      }
    }
  }

  // 4. For newly merged / queued packages without a published domain icon yet, fall back to the PR author/publisher GitHub avatar
  if (!inCatalog && candidates.length === 0 && isHumanGitHubOwner(hint?.author)) {
    candidates.push(`https://github.com/${hint!.author}`);
  }

  return { candidates, inCatalog };
}

async function tryFetchDomainFavicon(domain: string): Promise<ResolvedIconBinary | null> {
  const proxy = getGitHubProxy();
  if (proxy) {
    const pRes = await fetchWithTimeout(
      `${proxy.origin}/_icon/domain?d=${encodeURIComponent(domain)}`,
      githubTimeout(2500),
      { 'X-Pulse-Proxy-Key': proxy.key }
    );
    if (pRes && pRes.status === 200) {
      const ct = pRes.headers.get('content-type') || 'image/png';
      if (ct.startsWith('image/')) {
        const bytes = new Uint8Array(await pRes.arrayBuffer());
        if (bytes.byteLength >= 150 && bytes.byteLength <= 512_000) {
          return { bytes, contentType: ct };
        }
      }
    }
    return null;
  }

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

  const proxy = getGitHubProxy();
  const res = proxy
    ? await fetchWithTimeout(
        `${proxy.origin}/_icon/github?u=${encodeURIComponent(clean)}`,
        githubTimeout(2500),
        { 'X-Pulse-Proxy-Key': proxy.key }
      )
    : await fetchWithTimeout(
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

async function computePackageIcon(packageId: string): Promise<{
  resolved: ResolvedIconBinary | null;
  inCatalog: boolean;
}> {
  const { candidates: urls, inCatalog } = await resolveCandidateUrls(packageId);
  if (urls.length === 0) return { resolved: null, inCatalog };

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
    if (icon) return { resolved: icon, inCatalog };
  }

  for (const owner of ghOwnersToTry.slice(0, 2)) {
    const avatar = await tryFetchGitHubOwnerAvatar(owner);
    if (avatar) return { resolved: avatar, inCatalog };
  }

  for (const domain of domainsToTry) {
    if (!nonGenericDomains.includes(domain)) {
      const icon = await tryFetchDomainFavicon(domain);
      if (icon) return { resolved: icon, inCatalog };
    }
  }

  return { resolved: null, inCatalog };
}

const inflightStatusLookups = new Map<string, Promise<IconLookupResult>>();

export async function resolvePackageIconWithStatus(packageId: string): Promise<IconLookupResult> {
  const rawCleanId = packageId.trim().replace(/\.(?:png|ico|webp)$/i, '');
  if (!rawCleanId || rawCleanId.length > 140) return { icon: null, pendingCatalog: false };
  const normalizedBase = normalizeIconBasePackageId(rawCleanId);
  const baseSummary =
    normalizedBase !== rawCleanId ? await getPackageSummaryFast(normalizedBase) : null;
  const cleanId = baseSummary ? baseSummary.id : rawCleanId;

  const cacheKey = `pkg-icon:v2:${cleanId.toLowerCase()}`;
  const cached = await readIconCache(cacheKey);
  if (cached) {
    if (cached.miss || !cached.base64 || !cached.contentType) {
      safeMetric('pulse.icon', 1, { outcome: 'cache_miss_hit' });
      return { icon: null, pendingCatalog: Boolean(cached.pendingCatalog) };
    }
    safeMetric('pulse.icon', 1, { outcome: 'cache_hit' });
    return {
      icon: {
        bytes: new Uint8Array(Buffer.from(cached.base64, 'base64')),
        contentType: cached.contentType
      },
      pendingCatalog: false
    };
  }

  const existingPromise = inflightStatusLookups.get(cacheKey);
  if (existingPromise) return existingPromise;

  const lookupPromise = (async () => {
    const startedAt = performance.now();
    let inCatalog = false;
    try {
      const res = await computePackageIcon(cleanId);
      inCatalog = res.inCatalog;
      const resolved = res.resolved;
      if (!resolved) {
        const pendingCatalog = !inCatalog;
        await writeIconCache(
          cacheKey,
          { miss: true, pendingCatalog },
          pendingCatalog ? 300 : 3600
        );
        safeMetric('pulse.icon', 1, {
          outcome: pendingCatalog ? 'not_found_pending' : 'not_found'
        });
        return { icon: null, pendingCatalog };
      }
      await writeIconCache(
        cacheKey,
        {
          contentType: resolved.contentType,
          base64: Buffer.from(resolved.bytes).toString('base64')
        },
        7 * 86400
      );
      safeMetric('pulse.icon', 1, {
        outcome: inCatalog ? 'resolved' : 'resolved_pending'
      });
      return { icon: resolved, pendingCatalog: false };
    } finally {
      safeMetric('pulse.icon.duration_ms', Math.round(performance.now() - startedAt), {
        source: inCatalog ? 'catalog' : 'pending'
      });
      inflightStatusLookups.delete(cacheKey);
    }
  })();

  inflightStatusLookups.set(cacheKey, lookupPromise);
  return lookupPromise;
}

export async function resolvePackageIcon(packageId: string): Promise<ResolvedIconBinary | null> {
  return (await resolvePackageIconWithStatus(packageId)).icon;
}
