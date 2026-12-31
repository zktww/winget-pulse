import { getCache, metric } from '@vercel/functions';
import { parse as parseYaml } from 'yaml';
import { getGitHubProxy, githubTimeout } from './github/client.js';
import type {
  ManifestInstallerItem,
  ManifestMetadata,
  ManifestPackageDependency
} from '../shared/types';

interface RawLocaleYaml {
  PackageName?: string;
  Publisher?: string;
  ShortDescription?: string;
  Description?: string;
  PackageUrl?: string;
  PublisherUrl?: string;
  License?: string;
  LicenseUrl?: string;
  ReleaseNotes?: string;
  ReleaseNotesUrl?: string;
}

interface RawNestedInstallerFile {
  RelativeFilePath?: string;
  PortableCommandAlias?: string;
}

interface RawDependenciesBlock {
  PackageDependencies?: Array<{
    PackageIdentifier?: string;
    MinimumVersion?: string | number;
  }>;
}

interface RawInstallerEntry {
  Architecture?: string;
  InstallerType?: string;
  NestedInstallerType?: string;
  NestedInstallerFiles?: RawNestedInstallerFile[];
  PortableCommandAlias?: string;
  Scope?: string;
  InstallerLocale?: string;
  InstallerUrl?: string;
  InstallerSha256?: string;
  ElevationRequirement?: string;
  UpgradeBehavior?: string;
  MinimumOSVersion?: string | number;
  ReleaseDate?: string | Date;
  Commands?: string[];
  Dependencies?: RawDependenciesBlock;
}

interface RawInstallerYaml extends RawLocaleYaml {
  InstallerType?: string;
  NestedInstallerType?: string;
  NestedInstallerFiles?: RawNestedInstallerFile[];
  PortableCommandAlias?: string;
  Scope?: string;
  InstallerLocale?: string;
  ElevationRequirement?: string;
  UpgradeBehavior?: string;
  MinimumOSVersion?: string | number;
  ReleaseDate?: string | Date;
  Commands?: string[];
  Dependencies?: RawDependenciesBlock;
  Installers?: RawInstallerEntry[];
}

// Primary direct GitHub CDN first (fastest & freshest on Vercel POPs), with mirrors as bounded fallbacks
const MANIFEST_MIRRORS: Array<{ base: string; timeoutMs: number }> = [
  { base: 'https://raw.githubusercontent.com', timeoutMs: 1600 },
  { base: 'https://cdn.statically.io/gh', timeoutMs: 1300 },
  { base: 'https://raw.githack.com', timeoutMs: 1300 }
];

interface CachedManifestEnvelope {
  miss?: boolean;
  data?: ManifestMetadata;
}

const manifestMemo = new Map<string, { expiresAt: number; env: CachedManifestEnvelope }>();

function memoGetManifest(key: string): CachedManifestEnvelope | null {
  const hit = manifestMemo.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    manifestMemo.delete(key);
    return null;
  }
  return hit.env;
}

function memoSetManifest(key: string, env: CachedManifestEnvelope, ttlSeconds: number): void {
  if (manifestMemo.size >= 350) {
    const oldest = manifestMemo.keys().next().value;
    if (oldest) manifestMemo.delete(oldest);
  }
  manifestMemo.set(key, { expiresAt: Date.now() + ttlSeconds * 1000, env });
}

export async function fetchManifestFileWithMirrors(
  repo: string,
  packageId: string,
  version: string,
  fileName: string
): Promise<string | null> {
  const firstLetter = packageId.charAt(0).toLowerCase();
  const segments = packageId
    .split('.')
    .map((s) => encodeURIComponent(s))
    .join('/');
  const relPath = `manifests/${firstLetter}/${segments}/${encodeURIComponent(version)}/${encodeURIComponent(fileName)}`;

  const proxy = getGitHubProxy();
  const candidates: Array<{ url: string; timeoutMs: number; headers?: Record<string, string> }> = proxy
    ? [
        // Prefer direct jsDelivr CDN first to save Cloudflare Worker daily invocations;
        // fall back to Cloudflare edge-cached /_raw relay for brand-new commits or misses.
        {
          url: `https://cdn.jsdelivr.net/gh/${repo}@master/${relPath}`,
          timeoutMs: 1800
        },
        {
          url: `${proxy.origin}/_raw/${repo}/master/${relPath}`,
          timeoutMs: githubTimeout(2000),
          headers: { 'X-Pulse-Proxy-Key': proxy.key }
        },
        ...MANIFEST_MIRRORS.map((m) => ({
          url: `${m.base}/${repo}/master/${relPath}`,
          timeoutMs: m.timeoutMs
        }))
      ]
    : MANIFEST_MIRRORS.map((m) => ({
        url: `${m.base}/${repo}/master/${relPath}`,
        timeoutMs: m.timeoutMs
      }));

  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate.url, {
        headers: {
          'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)',
          ...candidate.headers
        },
        signal: AbortSignal.timeout(candidate.timeoutMs)
      });
      if (res.status === 200) {
        return await res.text();
      }
      if (res.status === 404 && !candidate.url.startsWith('https://cdn.jsdelivr.net/')) {
        return null;
      }
      // On 429, 5xx, or stale jsDelivr 404 on freshly merged packages, try next mirror
    } catch {
      // Timeout or network failure -> try next mirror
    }
  }
  return null;
}

function rankArch(arch: string): number {
  const a = arch.toLowerCase();
  if (a === 'x64') return 0;
  if (a === 'arm64') return 1;
  if (a === 'x86') return 2;
  if (a === 'neutral') return 3;
  return 4;
}

function rankLocale(loc: string | null): number {
  if (!loc) return 0;
  const l = loc.toLowerCase();
  if (l.startsWith('zh')) return 1;
  if (l.startsWith('en')) return 2;
  return 3;
}

function extractCleanInstallers(installerDoc: RawInstallerYaml): ManifestInstallerItem[] {
  const rawList = Array.isArray(installerDoc.Installers) ? installerDoc.Installers : [];
  if (rawList.length === 0) return [];

  const normalized: ManifestInstallerItem[] = [];
  for (const inst of rawList) {
    const url = (inst?.InstallerUrl ?? '').trim();
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const arch = (inst?.Architecture ?? 'neutral').trim().toLowerCase();
    const rawType =
      inst?.NestedInstallerType ??
      installerDoc.NestedInstallerType ??
      inst?.InstallerType ??
      installerDoc.InstallerType ??
      null;
    const scope = (inst?.Scope ?? installerDoc.Scope ?? '').trim().toLowerCase() || null;
    const locale = (inst?.InstallerLocale ?? installerDoc.InstallerLocale ?? '').trim() || null;
    const sha = (inst?.InstallerSha256 ?? '').trim().toUpperCase() || null;

    normalized.push({
      architecture: arch,
      installerType: rawType ? rawType.toUpperCase() : null,
      scope,
      installerLocale: locale,
      installerUrl: url,
      installerSha256: sha
    });
  }

  // Sort preferred architectures & locales (neutral / zh / en) first, then deduplicate
  normalized.sort((a, b) => {
    const archDiff = rankArch(a.architecture) - rankArch(b.architecture);
    if (archDiff !== 0) return archDiff;
    return rankLocale(a.installerLocale) - rankLocale(b.installerLocale);
  });

  const seenUrl = new Set<string>();
  const bySlot = new Map<string, ManifestInstallerItem>();
  for (const item of normalized) {
    if (seenUrl.has(item.installerUrl)) continue;
    const locTier = rankLocale(item.installerLocale) <= 2 ? (item.installerLocale ?? 'default') : 'other';
    const slotKey = `${item.architecture}|${item.installerType ?? ''}|${item.scope ?? ''}|${locTier}`;
    if (bySlot.has(slotKey)) continue;
    seenUrl.add(item.installerUrl);
    bySlot.set(slotKey, item);
    if (bySlot.size >= 10) break;
  }

  return Array.from(bySlot.values());
}

function normalizeReleaseDate(raw: unknown): string | null {
  if (!raw) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function cleanReleaseNotesText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 2400);
}

export async function fetchManifestMetadata(
  repo: string,
  packageId: string,
  version: string | null
): Promise<ManifestMetadata | null> {
  if (!version || !packageId.includes('.')) return null;

  const cacheKey = `manifest:v5:${packageId}@${version}`;
  const inMem = memoGetManifest(cacheKey);
  if (inMem) {
    return inMem.miss ? null : (inMem.data ?? null);
  }

  let runtimeCache: ReturnType<typeof getCache> | null = null;
  try {
    runtimeCache = getCache();
    const cached = (await runtimeCache.get(cacheKey)) as CachedManifestEnvelope | ManifestMetadata | undefined;
    if (cached) {
      if ('miss' in cached || 'data' in cached) {
        const env = cached as CachedManifestEnvelope;
        memoSetManifest(cacheKey, env, env.miss ? 900 : 3600);
        metric('pulse.manifest_fetch', 1, { outcome: env.miss ? 'neg_cache_hit' : 'cache_hit' });
        return env.miss ? null : (env.data ?? null);
      }
      const legacy = cached as ManifestMetadata;
      memoSetManifest(cacheKey, { data: legacy }, 3600);
      metric('pulse.manifest_fetch', 1, { outcome: 'cache_hit' });
      return legacy;
    }
  } catch {
    runtimeCache = null;
  }

  const persistEnvelope = async (env: CachedManifestEnvelope, ttl: number) => {
    memoSetManifest(cacheKey, env, ttl);
    if (runtimeCache) {
      try {
        await runtimeCache.set(cacheKey, env, { ttl });
      } catch {
        // Ignore cache write errors outside Vercel runtime
      }
    }
  };

  const [localeRaw, zhLocaleRaw, installerRaw] = await Promise.all([
    fetchManifestFileWithMirrors(repo, packageId, version, `${packageId}.locale.en-US.yaml`),
    fetchManifestFileWithMirrors(repo, packageId, version, `${packageId}.locale.zh-CN.yaml`),
    fetchManifestFileWithMirrors(repo, packageId, version, `${packageId}.installer.yaml`)
  ]);

  let localeDoc: RawLocaleYaml = {};
  let zhLocaleDoc: RawLocaleYaml = {};
  let installerDoc: RawInstallerYaml = {};

  if (!localeRaw && !zhLocaleRaw && !installerRaw) {
    const singleRaw = await fetchManifestFileWithMirrors(
      repo,
      packageId,
      version,
      `${packageId}.yaml`
    );
    if (!singleRaw) {
      metric('pulse.manifest_fetch', 1, { outcome: 'miss' });
      await persistEnvelope({ miss: true }, 900);
      return null;
    }
    try {
      const parsed = parseYaml(singleRaw) as RawInstallerYaml;
      localeDoc = parsed ?? {};
      installerDoc = parsed ?? {};
    } catch {
      await persistEnvelope({ miss: true }, 900);
      return null;
    }
  } else {
    try {
      if (localeRaw) localeDoc = (parseYaml(localeRaw) as RawLocaleYaml) ?? {};
      if (zhLocaleRaw) zhLocaleDoc = (parseYaml(zhLocaleRaw) as RawLocaleYaml) ?? {};
      if (installerRaw) installerDoc = (parseYaml(installerRaw) as RawInstallerYaml) ?? {};
    } catch {
      await persistEnvelope({ miss: true }, 900);
      return null;
    }
  }

  const installers = Array.isArray(installerDoc.Installers) ? installerDoc.Installers : [];
  const archSet = new Set<string>();
  const scopeSet = new Set<string>();
  const cmdSet = new Set<string>();
  const depMap = new Map<string, ManifestPackageDependency>();

  const addCmd = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const c = raw.trim();
    if (c && c.length <= 48 && cmdSet.size < 16) cmdSet.add(c);
  };
  const addDeps = (block: RawDependenciesBlock | undefined) => {
    for (const d of block?.PackageDependencies ?? []) {
      const id = (d?.PackageIdentifier ?? '').trim();
      if (!id || !id.includes('.') || depMap.size >= 12) continue;
      if (!depMap.has(id.toLowerCase())) {
        depMap.set(id.toLowerCase(), {
          packageId: id,
          minimumVersion:
            d?.MinimumVersion !== undefined && d?.MinimumVersion !== null
              ? String(d.MinimumVersion).trim() || null
              : null
        });
      }
    }
  };

  if (installerDoc.Scope) scopeSet.add(String(installerDoc.Scope).trim().toLowerCase());
  for (const c of installerDoc.Commands ?? []) addCmd(c);
  addCmd(installerDoc.PortableCommandAlias);
  for (const nf of installerDoc.NestedInstallerFiles ?? []) addCmd(nf?.PortableCommandAlias);
  addDeps(installerDoc.Dependencies);

  let firstElevation: string | null = installerDoc.ElevationRequirement
    ? String(installerDoc.ElevationRequirement).trim()
    : null;
  let firstUpgradeBehavior: string | null = installerDoc.UpgradeBehavior
    ? String(installerDoc.UpgradeBehavior).trim()
    : null;
  let firstMinOs: string | null =
    installerDoc.MinimumOSVersion !== undefined && installerDoc.MinimumOSVersion !== null
      ? String(installerDoc.MinimumOSVersion).trim() || null
      : null;
  let firstReleaseDate: string | null = normalizeReleaseDate(installerDoc.ReleaseDate);

  for (const inst of installers) {
    if (inst?.Architecture) archSet.add(inst.Architecture);
    if (inst?.Scope) scopeSet.add(String(inst.Scope).trim().toLowerCase());
    if (!firstElevation && inst?.ElevationRequirement) {
      firstElevation = String(inst.ElevationRequirement).trim();
    }
    if (!firstUpgradeBehavior && inst?.UpgradeBehavior) {
      firstUpgradeBehavior = String(inst.UpgradeBehavior).trim();
    }
    if (!firstMinOs && inst?.MinimumOSVersion !== undefined && inst?.MinimumOSVersion !== null) {
      firstMinOs = String(inst.MinimumOSVersion).trim() || null;
    }
    if (!firstReleaseDate && inst?.ReleaseDate) {
      firstReleaseDate = normalizeReleaseDate(inst.ReleaseDate);
    }
    for (const c of inst?.Commands ?? []) addCmd(c);
    addCmd(inst?.PortableCommandAlias);
    for (const nf of inst?.NestedInstallerFiles ?? []) addCmd(nf?.PortableCommandAlias);
    addDeps(inst?.Dependencies);
  }

  const cleanInstallers = extractCleanInstallers(installerDoc);
  const primaryInstaller = cleanInstallers[0];
  const rawFirst = installers[0];
  const rawType =
    primaryInstaller?.installerType ??
    installerDoc.NestedInstallerType ??
    rawFirst?.NestedInstallerType ??
    installerDoc.InstallerType ??
    rawFirst?.InstallerType ??
    null;

  const firstLetter = packageId.charAt(0).toLowerCase();
  const manifestPath = `manifests/${firstLetter}/${packageId.split('.').join('/')}/${version}`;

  const metadata: ManifestMetadata = {
    packageName:
      localeDoc.PackageName ?? zhLocaleDoc.PackageName ?? installerDoc.PackageName ?? null,
    packageNameZh: zhLocaleDoc.PackageName ?? null,
    publisher:
      localeDoc.Publisher ?? zhLocaleDoc.Publisher ?? installerDoc.Publisher ?? null,
    shortDescription:
      localeDoc.ShortDescription ??
      zhLocaleDoc.ShortDescription ??
      installerDoc.ShortDescription ??
      null,
    shortDescriptionZh: zhLocaleDoc.ShortDescription ?? null,
    description:
      localeDoc.Description ?? zhLocaleDoc.Description ?? installerDoc.Description ?? null,
    descriptionZh: zhLocaleDoc.Description ?? null,
    homepage:
      localeDoc.PackageUrl ??
      zhLocaleDoc.PackageUrl ??
      localeDoc.PublisherUrl ??
      installerDoc.PackageUrl ??
      installerDoc.PublisherUrl ??
      null,
    license: localeDoc.License ?? zhLocaleDoc.License ?? installerDoc.License ?? null,
    licenseUrl: localeDoc.LicenseUrl ?? zhLocaleDoc.LicenseUrl ?? null,
    releaseNotesUrl: localeDoc.ReleaseNotesUrl ?? zhLocaleDoc.ReleaseNotesUrl ?? null,
    releaseNotes: cleanReleaseNotesText(localeDoc.ReleaseNotes ?? installerDoc.ReleaseNotes),
    releaseNotesZh: cleanReleaseNotesText(zhLocaleDoc.ReleaseNotes),
    releaseDate: firstReleaseDate,
    publisherUrl:
      localeDoc.PublisherUrl ?? zhLocaleDoc.PublisherUrl ?? installerDoc.PublisherUrl ?? null,
    installerType: rawType ? rawType.toUpperCase() : null,
    architectures: Array.from(archSet),
    sampleSha256: primaryInstaller?.installerSha256 ?? rawFirst?.InstallerSha256 ?? null,
    sampleInstallerUrl: primaryInstaller?.installerUrl ?? rawFirst?.InstallerUrl ?? null,
    manifestPath,
    installers: cleanInstallers,
    elevationRequirement: firstElevation,
    scopes: Array.from(scopeSet).filter(Boolean),
    upgradeBehavior: firstUpgradeBehavior,
    minimumOsVersion: firstMinOs,
    commands: Array.from(cmdSet),
    packageDependencies: Array.from(depMap.values())
  };

  metric('pulse.manifest_fetch', 1, { outcome: 'fetched' });
  await persistEnvelope({ data: metadata }, 86400);

  return metadata;
}
