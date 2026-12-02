import { getCache, metric } from '@vercel/functions';
import { parse as parseYaml } from 'yaml';
import type { ManifestMetadata } from '../shared/types';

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
  InstallerUrl?: string;
  InstallerSha256?: string;
}

interface RawInstallerYaml extends RawLocaleYaml {
  InstallerType?: string;
  NestedInstallerType?: string;
  Installers?: RawInstallerEntry[];
}

const MANIFEST_MIRRORS = [
  'https://raw.githack.com',
  'https://cdn.statically.io/gh',
  'https://raw.githubusercontent.com'
];

function hashSeed(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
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
  const startIdx = hashSeed(packageId) % MANIFEST_MIRRORS.length;

  for (let i = 0; i < MANIFEST_MIRRORS.length; i++) {
    const base = MANIFEST_MIRRORS[(startIdx + i) % MANIFEST_MIRRORS.length];
    const url =
      base === 'https://cdn.statically.io/gh'
        ? `${base}/${repo}/master/${relPath}`
        : `${base}/${repo}/master/${relPath}`;

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)' }
      });
      if (res.status === 200) {
        return await res.text();
      }
      if (res.status === 404) {
        return null;
      }
      // On 429 or 5xx, try next mirror
    } catch {
      // Try next mirror
    }
  }
  return null;
}

export async function fetchManifestMetadata(
  repo: string,
  packageId: string,
  version: string | null
): Promise<ManifestMetadata | null> {
  if (!version || !packageId.includes('.')) return null;

  const cacheKey = `manifest:v2:${packageId}@${version}`;
  let runtimeCache: ReturnType<typeof getCache> | null = null;
  try {
    runtimeCache = getCache();
    const cached = await runtimeCache.get(cacheKey);
    if (cached) {
      metric('pulse.manifest_fetch', 1, { outcome: 'cache_hit' });
      return cached as ManifestMetadata;
    }
  } catch {
    runtimeCache = null;
  }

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
      return null;
    }
    try {
      const parsed = parseYaml(singleRaw) as RawInstallerYaml;
      localeDoc = parsed ?? {};
      installerDoc = parsed ?? {};
    } catch {
      return null;
    }
  } else {
    try {
      if (localeRaw) localeDoc = (parseYaml(localeRaw) as RawLocaleYaml) ?? {};
      if (installerRaw) installerDoc = (parseYaml(installerRaw) as RawInstallerYaml) ?? {};
    } catch {
      return null;
    }
  }

  const installers = Array.isArray(installerDoc.Installers) ? installerDoc.Installers : [];
  const archSet = new Set<string>();
  for (const inst of installers) {
    if (inst?.Architecture) archSet.add(inst.Architecture);
  }

  const primaryInstaller = installers[0];
  const rawType =
    installerDoc.NestedInstallerType ??
    primaryInstaller?.NestedInstallerType ??
    installerDoc.InstallerType ??
    primaryInstaller?.InstallerType ??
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
    sampleSha256: primaryInstaller?.InstallerSha256 ?? null,
    sampleInstallerUrl: primaryInstaller?.InstallerUrl ?? null,
    manifestPath
  };

  metric('pulse.manifest_fetch', 1, { outcome: 'fetched' });

  if (runtimeCache) {
    try {
      await runtimeCache.set(cacheKey, metadata, { ttl: 86400 });
    } catch {
      // Ignore cache write errors outside Vercel runtime
    }
  }

  return metadata;
}
