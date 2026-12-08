const SYSTEM_RUNTIME_RE =
  /^(?:Microsoft\.(?:VCLibs|UI\.Xaml|NET\.Native|DirectX|WindowsAppRuntime|EdgeWebView2Runtime|Advertising|DotNet\.DesktopRuntime|VC\+\+)|ARP\\|MSIX\\)/i;

const IGNORED_TOKENS = new Set([
  'microsoft.winget.dsc',
  'winget.zktww.cn',
  'aka.ms',
  'setup.winget',
  'winget-pack.ps1',
  'winget-pack.bat',
  'apps.json'
]);

const FILE_EXT_RE =
  /\.(?:exe|msi|msix|appx|zip|json|ya?ml|ps1|bat|cmd|winget|svg|png|html|js|ts|md|txt)$/i;
const VALID_PKG_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,60}\.[A-Za-z0-9][A-Za-z0-9._+-]{0,80}$/;

export function parseWingetImportText(rawText: string): {
  ids: string[];
  skippedSystemCount: number;
} {
  const trimmed = rawText.trim();
  if (!trimmed) return { ids: [], skippedSystemCount: 0 };

  const candidates: string[] = [];

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        Sources?: Array<{ Packages?: Array<{ PackageIdentifier?: string; Id?: string }> }>;
        Packages?: Array<{ PackageIdentifier?: string; Id?: string }>;
      };
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') candidates.push(item);
          else if (item && typeof item === 'object') {
            const id =
              (item as { PackageIdentifier?: string; id?: string }).PackageIdentifier ??
              (item as { id?: string }).id;
            if (id) candidates.push(id);
          }
        }
      } else {
        for (const src of parsed.Sources ?? []) {
          for (const pkg of src.Packages ?? []) {
            if (pkg.PackageIdentifier) candidates.push(pkg.PackageIdentifier);
            else if (pkg.Id) candidates.push(pkg.Id);
          }
        }
        for (const pkg of parsed.Packages ?? []) {
          if (pkg.PackageIdentifier) candidates.push(pkg.PackageIdentifier);
          else if (pkg.Id) candidates.push(pkg.Id);
        }
      }
    } catch {
      // Fall through to line/token extraction if JSON is malformed
    }
  }

  if (candidates.length === 0) {
    const tokens = trimmed.split(/[\s,;'"`()[\]{}]+/);
    for (const tok of tokens) {
      const clean = tok.trim();
      if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes(':')) continue;
      if (FILE_EXT_RE.test(clean)) continue;
      if (IGNORED_TOKENS.has(clean.toLowerCase())) continue;
      if (/^\d+(?:\.\d+)+$/.test(clean)) continue;
      if (VALID_PKG_TOKEN_RE.test(clean)) {
        candidates.push(clean);
      }
    }
  }

  const seen = new Set<string>();
  const ids: string[] = [];
  let skippedSystemCount = 0;

  for (const raw of candidates) {
    const id = raw.trim();
    if (!id) continue;
    if (SYSTEM_RUNTIME_RE.test(id)) {
      skippedSystemCount++;
      continue;
    }
    if (!VALID_PKG_TOKEN_RE.test(id) || FILE_EXT_RE.test(id)) continue;
    if (IGNORED_TOKENS.has(id.toLowerCase())) continue;
    const lower = id.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    ids.push(id);
  }

  return { ids: ids.slice(0, 80), skippedSystemCount };
}
