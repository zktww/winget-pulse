const SYSTEM_RUNTIME_RE =
  /^(?:Microsoft\.(?:VCLibs|UI\.Xaml|NET\.Native|DirectX|WindowsAppRuntime|EdgeWebView2Runtime|Advertising|DotNet\.DesktopRuntime|VC\+\+)|ARP\\|MSIX\\)/i;

const IGNORED_TOKENS = new Set([
  'microsoft.winget.dsc',
  'winget.zktww.cn',
  'aka.ms',
  'setup.winget',
  'upgrade.winget',
  'winget-pack.ps1',
  'winget-upgrade.ps1',
  'winget-pack.bat',
  'winget-upgrade.bat',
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

export type PackExportFormat = 'dsc' | 'ps1' | 'cmd';
export type PackActionMode = 'install' | 'upgrade';

export function generatePackScript(
  packageIds: string[],
  format: PackExportFormat,
  silent: boolean,
  shareUrl?: string,
  opts?: { actionMode?: PackActionMode; packTitle?: string }
): { code: string; filename: string; usageHintZh: string; usageHintEn: string } {
  const actionMode: PackActionMode = opts?.actionMode ?? 'install';
  const isUpgrade = actionMode === 'upgrade';
  const verb = isUpgrade ? 'upgrade' : 'install';
  const verbEn = isUpgrade ? 'Upgrading' : 'Installing';
  const safeTitle = (opts?.packTitle ?? '').replace(/[\r\n`$"'\\;|<>]/g, '').trim().slice(0, 48);

  const originUrl =
    shareUrl ||
    `https://winget.zktww.cn/pack?ids=${encodeURIComponent(packageIds.join(','))}`;
  const flagStr = silent
    ? ' --silent --accept-package-agreements --accept-source-agreements'
    : ' --accept-package-agreements --accept-source-agreements';
  const titleHeader = safeTitle ? `# Pack: ${safeTitle}\n` : '';

  if (format === 'dsc') {
    const resources = packageIds
      .map(
        (id) =>
          `    - resource: Microsoft.WinGet.DSC/WinGetPackage\n` +
          `      id: ${id.replace(/[^A-Za-z0-9_]/g, '_')}\n` +
          `      directives:\n` +
          `        description: ${isUpgrade ? 'Ensure latest (installs if missing)' : 'Install'} ${id}\n` +
          `        allowPrerelease: false\n` +
          `      settings:\n` +
          `        id: ${id}\n` +
          `        source: winget` +
          (isUpgrade ? `\n        useLatest: true` : '')
      )
      .join('\n');

    const dscUpgradeWarn = isUpgrade
      ? `# WARNING: Microsoft.WinGet.DSC enforces declarative state (Ensure=Present, useLatest=true) — missing packages WILL be installed.\n` +
        `# For strict upgrade-only behavior on already-installed apps, export as PowerShell (.ps1) or CMD (.bat) instead.\n`
      : '';

    return {
      code:
        `# yaml-language-server: $schema=https://aka.ms/configuration-dsc-schema/0.2\n` +
        titleHeader +
        `# Generated by WinGet Pulse — Edit or share: ${originUrl}\n` +
        dscUpgradeWarn +
        `properties:\n` +
        `  configurationVersion: 0.2.0\n` +
        `  resources:\n${resources}\n`,
      filename: isUpgrade ? 'upgrade.winget' : 'setup.winget',
      usageHintZh: isUpgrade
        ? '提示: DSC 缺失时也会安装软件（仅升级已装软件请选 .ps1 / .bat） · 运行: winget configure -f upgrade.winget --accept-configuration-agreements'
        : '运行命令: winget configure -f setup.winget --accept-configuration-agreements',
      usageHintEn: isUpgrade
        ? 'Note: DSC also installs missing packages (use .ps1 / .bat for strict winget upgrade) · Run: winget configure -f upgrade.winget --accept-configuration-agreements'
        : 'Run: winget configure -f setup.winget --accept-configuration-agreements'
    };
  }

  if (format === 'ps1') {
    const items = packageIds.map((id) => `  "${id}"`).join(',\n');
    const fileBase = isUpgrade ? 'winget-upgrade.ps1' : 'winget-pack.ps1';
    return {
      code:
        titleHeader +
        `# Generated by WinGet Pulse — Edit or share: ${originUrl}\n` +
        `$ErrorActionPreference = "Continue"\n` +
        `$packages = @(\n${items}\n)\n\n` +
        `foreach ($pkg in $packages) {\n` +
        `  Write-Host ">> ${verbEn} $pkg ..." -ForegroundColor Cyan\n` +
        `  winget ${verb} -e --id $pkg${flagStr}\n` +
        `}\n`,
      filename: fileBase,
      usageHintZh: `运行方式: 在 PowerShell 终端粘贴执行或保存为 ${fileBase}`,
      usageHintEn: `Run in PowerShell terminal or save as ${fileBase}`
    };
  }

  const batFile = isUpgrade ? 'winget-upgrade.bat' : 'winget-pack.bat';
  return {
    code:
      `@echo off\r\n` +
      (safeTitle ? `REM Pack: ${safeTitle}\r\n` : '') +
      `REM Generated by WinGet Pulse - ${originUrl}\r\n` +
      packageIds.map((id) => `winget ${verb} -e --id ${id}${flagStr}`).join('\r\n') +
      `\r\necho Done!\r\npause\r\n`,
    filename: batFile,
    usageHintZh: `运行方式: 保存为 ${batFile} 后双击运行`,
    usageHintEn: `Save as ${batFile} and double-click to execute`
  };
}
