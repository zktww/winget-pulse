import { getCache, metric } from '@vercel/functions';
import { parse as parseYaml } from 'yaml';
import type { ManifestInstallerItem, ManifestMetadata } from '../shared/types';

interface RawLocaleYaml {
  ShortDescription?: string;
  Description?: string;
  PackageUrl?: string;
  PublisherUrl?: string;
  License?: string;
  LicenseUrl?: string;
  ReleaseNotesUrl?: string;
}

interface RawInstallerEntry {
  Architecture?: string;
  InstallerType?: string;
  NestedInstallerType?: string;
  Scope?: string;
  InstallerLocale?: string;
  InstallerUrl?: string;
  InstallerSha256?: string;
}

interface RawInstallerYaml extends RawLocaleYaml {
  InstallerType?: string;
  NestedInstallerType?: string;
  Scope?: string;
  InstallerLocale?: string;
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

  for (const mirror of MANIFEST_MIRRORS) {
    const url = `${mirror.base}/${repo}/master/${relPath}`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)' },
        signal: AbortSignal.timeout(mirror.timeoutMs)
      });
      if (res.status === 200) {
        return await res.text();
      }
      if (res.status === 404) {
        return null;
      }
      // On 429 or 5xx, try next mirror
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

export async function fetchManifestMetadata(
  repo: string,
  packageId: string,
  version: string | null
): Promise<ManifestMetadata | null> {
  if (!version || !packageId.includes('.')) return null;

  const cacheKey = `manifest:v3:${packageId}@${version}`;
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

  const [localeRaw, installerRaw] = await Promise.all([
    fetchManifestFileWithMirrors(repo, packageId, version, `${packageId}.locale.en-US.yaml`),
    fetchManifestFileWithMirrors(repo, packageId, version, `${packageId}.installer.yaml`)
  ]);

  let localeDoc: RawLocaleYaml = {};
  let installerDoc: RawInstallerYaml = {};

  if (!localeRaw && !installerRaw) {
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
      if (installerRaw) installerDoc = (parseYaml(installerRaw) as RawInstallerYaml) ?? {};
    } catch {
      await persistEnvelope({ miss: true }, 900);
      return null;
    }
  }

  const installers = Array.isArray(installerDoc.Installers) ? installerDoc.Installers : [];
  const archSet = new Set<string>();
  for (const inst of installers) {
    if (inst?.Architecture) archSet.add(inst.Architecture);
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
    shortDescription: localeDoc.ShortDescription ?? installerDoc.ShortDescription ?? null,
    description: localeDoc.Description ?? installerDoc.Description ?? null,
    homepage:
      localeDoc.PackageUrl ??
      localeDoc.PublisherUrl ??
      installerDoc.PackageUrl ??
      installerDoc.PublisherUrl ??
      null,
    license: localeDoc.License ?? installerDoc.License ?? null,
    licenseUrl: localeDoc.LicenseUrl ?? null,
    releaseNotesUrl: localeDoc.ReleaseNotesUrl ?? null,
    publisherUrl: localeDoc.PublisherUrl ?? installerDoc.PublisherUrl ?? null,
    installerType: rawType ? rawType.toUpperCase() : null,
    architectures: Array.from(archSet),
    sampleSha256: primaryInstaller?.installerSha256 ?? rawFirst?.InstallerSha256 ?? null,
    sampleInstallerUrl: primaryInstaller?.installerUrl ?? rawFirst?.InstallerUrl ?? null,
    manifestPath,
    installers: cleanInstallers
  };

  metric('pulse.manifest_fetch', 1, { outcome: 'fetched' });
  await persistEnvelope({ data: metadata }, 86400);

  return metadata;
}
