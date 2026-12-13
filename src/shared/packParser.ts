import { packParams, validPackId } from './packIds.js';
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
  'winget-packages.json',
  'winget-pack.ubundle',
  'apps.json'
]);

const FILE_EXT_RE =
  /\.(?:exe|msi|msix|appx|zip|json|ubundle|ya?ml|ps1|bat|cmd|winget|svg|png|html|js|ts|md|txt)$/i;
const VALID_PKG_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,60}\.[A-Za-z0-9][A-Za-z0-9._+-]{0,80}$/;

export function parseWingetImportText(rawText: string): {
  ids: string[];
  skippedInvalidCount: number;
  skippedSystemCount: number;
  skippedOtherManagerCount: number;
  detectedFormat: 'winget-json' | 'ubundle' | 'text';
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ids: [], skippedInvalidCount: 0, skippedSystemCount: 0, skippedOtherManagerCount: 0, detectedFormat: 'text' };
  }

  const candidates: string[] = [];
  let skippedOtherManagerCount = 0;
  let detectedFormat: 'winget-json' | 'ubundle' | 'text' = 'text';
  let parsedStructuredJson = false;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        export_version?: number;
        Sources?: Array<{ Packages?: Array<{ PackageIdentifier?: string; Id?: string }> }>;
        Packages?: Array<{ PackageIdentifier?: string; Id?: string; ManagerName?: string }>;
        packages?: Array<{
          Id?: string;
          PackageIdentifier?: string;
          ManagerName?: string;
          Source?: string;
        }>;
      };
      if (Array.isArray(parsed)) {
        parsedStructuredJson = true;
        detectedFormat = 'winget-json';
        for (const item of parsed) {
          if (typeof item === 'string') candidates.push(item);
          else if (item && typeof item === 'object') {
            const id =
              (item as { PackageIdentifier?: string; Id?: string; id?: string }).PackageIdentifier ??
              (item as { Id?: string; id?: string }).Id ??
              (item as { id?: string }).id;
            if (id) candidates.push(id);
          }
        }
      } else {
        if (Array.isArray(parsed.packages) || typeof parsed.export_version === 'number') {
          parsedStructuredJson = true;
          detectedFormat = 'ubundle';
          for (const pkg of parsed.packages ?? []) {
            const mgr = (pkg.ManagerName ?? '').trim().toLowerCase();
            if (mgr && mgr !== 'winget') {
              skippedOtherManagerCount++;
              continue;
            }
            const id = pkg.Id ?? pkg.PackageIdentifier;
            if (id) candidates.push(id);
          }
        }
        if (Array.isArray(parsed.Sources) || Array.isArray(parsed.Packages)) {
          parsedStructuredJson = true;
          if (detectedFormat === 'text') detectedFormat = 'winget-json';
          for (const src of parsed.Sources ?? []) {
            for (const pkg of src.Packages ?? []) {
              if (pkg.PackageIdentifier) candidates.push(pkg.PackageIdentifier);
              else if (pkg.Id) candidates.push(pkg.Id);
            }
          }
          for (const pkg of parsed.Packages ?? []) {
            const mgr = (pkg.ManagerName ?? '').trim().toLowerCase();
            if (mgr && mgr !== 'winget') {
              skippedOtherManagerCount++;
              continue;
            }
            if (pkg.PackageIdentifier) candidates.push(pkg.PackageIdentifier);
            else if (pkg.Id) candidates.push(pkg.Id);
          }
        }
      }
    } catch {
      // Fall through to line/token extraction if JSON is malformed
    }
  }

  if (candidates.length === 0 && !parsedStructuredJson) {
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
  let skippedInvalidCount = 0;
  let skippedSystemCount = 0;

  for (const raw of candidates) {
    if (typeof raw !== "string") { skippedInvalidCount++; continue; }
    const id = raw.trim();
    if (!id) continue;
    if (SYSTEM_RUNTIME_RE.test(id)) {
      skippedSystemCount++;
      continue;
    }
    if (!validPackId(id)) { skippedInvalidCount++; continue; }
    if (IGNORED_TOKENS.has(id.toLowerCase())) continue;
    const lower = id.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    ids.push(id);
  }

  return {
    ids,
    skippedInvalidCount,
    skippedSystemCount,
    skippedOtherManagerCount,
    detectedFormat
  };
}

export function generateWingetJson(
  packages: Array<{ PackageIdentifier: string; Version?: string }>,
  wingetVersion?: string
): string {
  if (!packages.length || !packages.every(pkg => validPackId(pkg.PackageIdentifier))) {
    throw new Error('Invalid or empty WinGet package list');
  }
  const payload = {
    $schema: 'https://aka.ms/winget-packages.schema.2.0.json',
    CreationDate: new Date().toISOString(),
    Sources: [
      {
        Packages: packages,
        SourceDetails: {
          Argument: 'https://cdn.winget.microsoft.com/cache',
          Identifier: 'Microsoft.Winget.Source_8wekyb3d8bbwe',
          Name: 'winget',
          Type: 'Microsoft.PreIndexed.Package'
        }
      }
    ],
    WinGetVersion: wingetVersion
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export type PackExportFormat = 'dsc' | 'ps1' | 'cmd' | 'json' | 'ubundle';
export type PackActionMode = 'install' | 'upgrade';

export function generatePackScript(
  packageIds: string[],
  format: PackExportFormat,
  silent: boolean,
  shareUrl?: string,
  opts?: {
    actionMode?: PackActionMode;
    packTitle?: string;
    resolvedPackages?: Array<{ id: string; name?: string | null }>;
  }
): { code: string; filename: string; usageHintZh: string; usageHintEn: string } {
  if (!packageIds.every(validPackId)) throw new Error('Invalid WinGet identifier');
  const actionMode: PackActionMode = opts?.actionMode ?? 'install';
  const isUpgrade = actionMode === 'upgrade';
  const verb = isUpgrade ? 'upgrade' : 'install';
  const verbEn = isUpgrade ? 'Upgrading' : 'Installing';
  const safeTitle = (opts?.packTitle ?? '').replace(/[\r\n`$"'\\;|<>]/g, '').trim().slice(0, 48);

  const originUrl =
    shareUrl?.replace(/[\r\n]/g, '') ||
    `https://winget.zktww.cn/pack?${packParams(packageIds)}`;
  const flagStr = silent
    ? ' --silent --accept-package-agreements --accept-source-agreements'
    : ' --accept-package-agreements --accept-source-agreements';
  const titleHeader = safeTitle ? `# Pack: ${safeTitle}\n` : '';

  if (format === 'dsc') {
    const resources = packageIds
      .map(
        (id, index) =>
          `    - resource: Microsoft.WinGet.DSC/WinGetPackage\n` +
          `      id: pkg_${index}_${id.replace(/[^A-Za-z0-9_]/g, '_')}\n` +
          `      directives:\n` +
          `        description: ${isUpgrade ? 'Ensure latest (installs if missing)' : 'Install'} ${id}\n` +
          `        allowPrerelease: false\n` +
          `      settings:\n` +
          `        id: ${JSON.stringify(id)}\n` +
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
    const items = packageIds.map((id) => `  '${id}'`).join(',\n');
    const fileBase = isUpgrade ? 'winget-upgrade.ps1' : 'winget-pack.ps1';
    return {
      code:
        titleHeader +
        `# Generated by WinGet Pulse — Edit or share: ${originUrl}\n` +
        `$ErrorActionPreference = "Continue"\n` +
        `$packages = @(\n${items}\n)\n\n` +
        `$failed = @()\n` +
        `foreach ($pkg in $packages) {\n` +
        `  Write-Host ">> ${verbEn} $pkg ..." -ForegroundColor Cyan\n` +
        `  winget ${verb} -e --id $pkg${flagStr}\n` +
        `  if ($LASTEXITCODE -ne 0) { $failed += $pkg }\n` +
        `}\n` +
        `Write-Host "Succeeded: $($packages.Count - $failed.Count) / $($packages.Count)"\n` +
        `if ($failed.Count) { Write-Warning "Failed or skipped: $($failed -join ', ')" }\n`,
      filename: fileBase,
      usageHintZh: `运行方式: 在 PowerShell 终端粘贴执行或保存为 ${fileBase}`,
      usageHintEn: `Run in PowerShell terminal or save as ${fileBase}`
    };
  }

  if (format === 'json') {
    return {
      code: generateWingetJson(packageIds.map(id => ({ PackageIdentifier: id })), '1.9.25200'),
      filename: 'winget-packages.json',
      usageHintZh: isUpgrade
        ? '提示: winget import 遇到未装软件也会安装 · 运行: winget import -i winget-packages.json --ignore-unavailable --accept-package-agreements --accept-source-agreements'
        : '运行命令: winget import -i winget-packages.json --ignore-unavailable --accept-package-agreements --accept-source-agreements',
      usageHintEn: isUpgrade
        ? 'Note: winget import also installs missing apps · Run: winget import -i winget-packages.json --ignore-unavailable --accept-package-agreements --accept-source-agreements'
        : 'Run: winget import -i winget-packages.json --ignore-unavailable --accept-package-agreements --accept-source-agreements'
    };
  }

  if (format === 'ubundle') {
    const nameMap = new Map<string, string>();
    for (const item of opts?.resolvedPackages ?? []) {
      if (item.id && item.name) nameMap.set(item.id.toLowerCase(), item.name);
    }
    const bundlePayload = {
      export_version: 3,
      packages: packageIds.map((id) => ({
        Id: id,
        Name: nameMap.get(id.toLowerCase()) ?? (id.split('.').slice(1).join(' ') || id),
        Version: '',
        Source: 'winget',
        ManagerName: 'Winget',
        InstallationOptions: {
          SkipHashCheck: false,
          InteractiveInstallation: !silent,
          RunAsAdministrator: false,
          Architecture: '',
          InstallationScope: '',
          CustomParameters: [],
          PreRelease: false,
          CustomInstallLocation: '',
          Version: ''
        },
        Updates: {
          UpdatesIgnored: false,
          IgnoredVersion: ''
        }
      })),
      incompatible_packages_info:
        'Generated by WinGet Pulse — compatible with UniGetUI (formerly WingetUI) 3.x',
      incompatible_packages: []
    };
    return {
      code: `${JSON.stringify(bundlePayload, null, 2)}\n`,
      filename: 'winget-pack.ubundle',
      usageHintZh:
        '运行方式: 下载 winget-pack.ubundle 后，用桌面端 UniGetUI (原 WingetUI) 打开软件包束即可图形化勾选安装或更新',
      usageHintEn:
        'Open winget-pack.ubundle in UniGetUI (formerly WingetUI) -> Package Bundles -> Open Bundle'
    };
  }

  const batFile = isUpgrade ? 'winget-upgrade.bat' : 'winget-pack.bat';
  return {
    code:
      `@echo off\r\nsetlocal DisableDelayedExpansion\r\nchcp 65001 >nul\r\nset /a failed=0\r\n` +
      packageIds.map((id) =>
        `winget ${verb} -e --id "${id}"${flagStr}\r\nif not "%ERRORLEVEL%"=="0" (set /a failed+=1 & echo Failed: "${id}")`
      ).join('\r\n') +
      `\r\necho Finished ${packageIds.length} tasks, failed or skipped: %failed%\r\npause\r\n`,
    filename: batFile,
    usageHintZh: `运行方式: 保存为 ${batFile} 后双击运行`,
    usageHintEn: `Save as ${batFile} and double-click to execute`
  };
}
