import { useState } from 'react';
import type { Locale } from '../i18n';
import { trackEvent } from '../lib/analytics';
import { triggerTextDownload } from '../lib/packGenerator';
import { CopyButton } from './CopyButton';

interface MaintainerAutomationCardProps {
  packageId: string;
  sampleVersion?: string | null;
  locale: Locale;
  onToast: (msg: string) => void;
}

export function MaintainerAutomationCard({
  packageId,
  sampleVersion,
  locale,
  onToast
}: MaintainerAutomationCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<'action' | 'cli'>('action');

  const nextVer = sampleVersion || '1.0.0';

  const workflowYaml = `name: Publish to WinGet

on:
  release:
    types: [published]
  workflow_dispatch:

jobs:
  publish-winget:
    runs-on: windows-latest
    steps:
      - name: Submit update PR to microsoft/winget-pkgs
        uses: vedantmgoyal9/winget-releaser@main
        with:
          identifier: ${packageId}
          token: \${{ secrets.WINGET_GITHUB_TOKEN }}
`;

  const cliCommands = `# 方式 A：使用社区主流发包工具 Komac（推荐，先装一次：winget install -e --id RussellBanks.Komac）
komac update ${packageId} --version ${nextVer} --urls https://example.com/Setup-x64.exe --submit

# 方式 B：使用微软官方 WingetCreate（先装一次：winget install -e --id Microsoft.WingetCreate）
wingetcreate update ${packageId} --version ${nextVer} --urls https://example.com/Setup-x64.exe --submit`;

  const cliCommandsEn = `# Option A: Using Komac CLI (Recommended — install once via: winget install -e --id RussellBanks.Komac)
komac update ${packageId} --version ${nextVer} --urls https://example.com/Setup-x64.exe --submit

# Option B: Using Microsoft WingetCreate (install once via: winget install -e --id Microsoft.WingetCreate)
wingetcreate update ${packageId} --version ${nextVer} --urls https://example.com/Setup-x64.exe --submit`;

  const activeCode = tab === 'action' ? workflowYaml : locale === 'zh' ? cliCommands : cliCommandsEn;

  return (
    <div className="mt-4 rounded-2xl p-5" style={{ background: 'var(--s1)' }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold">
              ⚙️{' '}
              {locale === 'zh'
                ? '开源维护者：一键接入 GitHub Release 自动发版'
                : 'Maintainer CI/CD: Auto-Publish GitHub Releases to WinGet'}
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] mono tint-brand">
              winget-releaser
            </span>
          </div>
          <p className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? `已预填 ${packageId} 专属配置，每次发布 GitHub Release 自动计算 SHA256 并向 microsoft/winget-pkgs 提 PR。`
              : `Pre-configured for ${packageId} — auto-submits SHA256-verified PRs to microsoft/winget-pkgs whenever you publish a GitHub Release.`}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="h-8 px-3.5 rounded-lg text-[12px] font-semibold cursor-pointer shrink-0 transition-colors"
          style={{
            background: expanded ? 'var(--brand)' : 'var(--s0)',
            color: expanded ? '#FFFFFF' : 'var(--brand)'
          }}
        >
          {expanded
            ? locale === 'zh'
              ? '收起配置 ▴'
              : 'Hide Config ▴'
            : locale === 'zh'
              ? '生成自动化配置 ▾'
              : 'Generate Workflow ▾'}
        </button>
      </div>

      {expanded ? (
        <div className="mt-4 space-y-3 pt-3" style={{ borderTop: '1px solid var(--line)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="inline-flex p-1 rounded-xl gap-1 text-[12px]"
              style={{ background: 'var(--s0)' }}
            >
              <button
                type="button"
                onClick={() => setTab('action')}
                className="px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors"
                style={{
                  background: tab === 'action' ? 'var(--brand)' : 'transparent',
                  color: tab === 'action' ? '#FFFFFF' : 'var(--muted)'
                }}
              >
                {locale === 'zh'
                  ? 'GitHub Actions (.github/workflows/winget.yml)'
                  : 'GitHub Actions (winget.yml)'}
              </button>
              <button
                type="button"
                onClick={() => setTab('cli')}
                className="px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors"
                style={{
                  background: tab === 'cli' ? 'var(--brand)' : 'transparent',
                  color: tab === 'cli' ? '#FFFFFF' : 'var(--muted)'
                }}
              >
                {locale === 'zh' ? '本地终端发包 (Komac / WingetCreate)' : 'Local CLI (Komac)'}
              </button>
            </div>

            <div className="flex items-center gap-2">
              {tab === 'action' ? (
                <button
                  type="button"
                  onClick={() => {
                    trackEvent('copy_maintainer_ci', {
                      package_id: packageId,
                      tab: 'download_yml'
                    });
                    triggerTextDownload('winget.yml', workflowYaml);
                  }}
                  className="h-8 px-3 rounded-lg text-[12px] font-semibold cursor-pointer"
                  style={{ background: 'var(--s0)' }}
                >
                  ⬇ winget.yml
                </button>
              ) : null}
              <CopyButton
                text={activeCode}
                label={locale === 'zh' ? '复制配置' : 'Copy'}
                locale={locale}
                analyticsEvent="copy_maintainer_ci"
                analyticsParams={{ package_id: packageId, tab }}
                onCopied={() =>
                  onToast(
                    tab === 'action'
                      ? locale === 'zh'
                        ? 'GitHub Actions 自动发版配置已复制'
                        : 'GitHub Actions workflow copied'
                      : locale === 'zh'
                        ? '本地更新发包命令已复制'
                        : 'CLI release command copied'
                  )
                }
                className="h-8 px-3.5 rounded-lg text-[12px] font-semibold text-white bg-[var(--brand)]"
              />
            </div>
          </div>

          <div className="rounded-2xl p-3.5" style={{ background: '#051026', color: '#E2E8F0' }}>
            <pre className="mono text-[11.5px] overflow-x-auto whitespace-pre leading-relaxed">
              {activeCode}
            </pre>
          </div>

          {tab === 'action' ? (
            <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--muted)' }}>
              {locale === 'zh'
                ? '接入步骤：① 确保你的 GitHub 账号已 Fork 过一次 microsoft/winget-pkgs；② 生成一枚勾选 public_repo 权限的 Classic PAT，填入你仓库 Settings → Secrets → Actions 的 WINGET_GITHUB_TOKEN；③ 将上方文件保存至 .github/workflows/winget.yml（注意：首次新包收录仍需手动提交一次，收录后所有版本升级即可全自动完成）。'
                : 'Setup: ① Fork microsoft/winget-pkgs once under your GitHub account; ② Create a Classic PAT with public_repo scope and save it as repository secret WINGET_GITHUB_TOKEN; ③ Save the file above as .github/workflows/winget.yml (note: initial new-package submission must be merged once before automated updates work).'}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
