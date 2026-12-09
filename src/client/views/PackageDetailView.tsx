import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ManifestInstallerItem, PackageDetailResponse } from '../../shared/types';
import {
  categoryLabel,
  formatDuration,
  formatEtaRange,
  formatRelativeAgo,
  type Locale
} from '../i18n';
import { AppAvatar } from '../components/AppAvatar';
import { CopyButton } from '../components/CopyButton';
import { SpaLink } from '../components/SpaLink';
import { InflightStatusPill } from '../components/StatusPill';
import type { RouteState } from '../lib/router';

interface PackageDetailViewProps {
  packageId: string;
  locale: Locale;
  selectedPackSet: Set<string>;
  onTogglePack: (id: string) => void;
  onNavigate: (route: RouteState) => void;
  onToast: (msg: string) => void;
}

export function PackageDetailView({
  packageId,
  locale,
  selectedPackSet,
  onTogglePack,
  onNavigate,
  onToast
}: PackageDetailViewProps) {
  const [data, setData] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const triggerRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  // Interactive winget install flags
  const [optSilent, setOptSilent] = useState(false);
  const [optUserScope, setOptUserScope] = useState(false);
  const [optCustomDir, setOptCustomDir] = useState(false);
  const [customDirPath, setCustomDirPath] = useState('');
  const [optUpgrade, setOptUpgrade] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setLoadError(false);

    (async () => {
      try {
        let res = await fetch(`/api/packages/${encodeURIComponent(packageId)}`);
        if (!res.ok && res.status !== 404) {
          await new Promise((r) => window.setTimeout(r, 350));
          if (cancelled) return;
          res = await fetch(`/api/packages/${encodeURIComponent(packageId)}`);
        }
        if (res.status === 404) {
          if (!cancelled) {
            setNotFound(true);
            setData(null);
          }
          return;
        }
        if (!res.ok) throw new Error('Failed to load package');
        const json = (await res.json()) as PackageDetailResponse;
        if (!cancelled) {
          setData(json);
          setLoadError(false);
          const defaultFolder = (json.package.moniker || json.package.name || json.package.id)
            .replace(/[^A-Za-z0-9._-]/g, '');
          setCustomDirPath(`D:\\Apps\\${defaultFolder || 'App'}`);
          document.title = `${json.package.name} (${json.package.id}) — WinGet Pulse`;
        }
      } catch {
        if (!cancelled) {
          setData(null);
          setLoadError(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [packageId, reloadNonce]);

  const avgWaitMinutes = useMemo(() => {
    if (!data || data.recentMergedPrs.length === 0) return null;
    const sum = data.recentMergedPrs.reduce((acc, item) => acc + item.waitMinutes, 0);
    return Math.round(sum / data.recentMergedPrs.length);
  }, [data]);

  const maxTimelineMinutes = useMemo(() => {
    if (!data || data.recentMergedPrs.length === 0) return 240;
    return Math.max(120, ...data.recentMergedPrs.map((m) => m.waitMinutes));
  }, [data]);

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-6">
        <div className="h-4 w-56 rounded skeleton" />
        <div className="flex items-start gap-5">
          <div className="w-16 h-16 rounded-2xl skeleton shrink-0" />
          <div className="space-y-3 flex-1">
            <div className="h-8 w-52 rounded-lg skeleton" />
            <div className="h-4 w-72 rounded skeleton" />
            <div className="h-4 w-full max-w-md rounded skeleton" />
          </div>
        </div>
        <div className="h-14 w-full rounded-2xl skeleton" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((k) => (
            <div key={k} className="h-20 rounded-2xl skeleton" />
          ))}
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-5 py-16 text-center space-y-4">
        <h1 className="text-[22px] font-bold">
          {locale === 'zh'
            ? `加载 ${packageId} 详情暂时超时`
            : `Temporarily failed to load ${packageId}`}
        </h1>
        <p className="text-[14px]" style={{ color: 'var(--muted)' }}>
          {locale === 'zh'
            ? '网络波动或上游响应较慢，点击下方按钮即可重新加载。'
            : 'Please retry loading this package page.'}
        </p>
        <div className="flex justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={triggerRetry}
            className="h-10 px-5 rounded-xl text-[13px] font-semibold text-white cursor-pointer"
            style={{ background: 'var(--brand)' }}
          >
            {locale === 'zh' ? '重新加载' : 'Retry'}
          </button>
          <button
            type="button"
            onClick={() => onNavigate({ name: 'packages' })}
            className="h-10 px-5 rounded-xl text-[13px] font-semibold cursor-pointer"
            style={{ background: 'var(--s1)' }}
          >
            {locale === 'zh' ? '返回软件库' : 'Browse Catalog'}
          </button>
        </div>
      </div>
    );
  }

  if (notFound || !data) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-5 py-16 text-center space-y-4">
        <h1 className="text-[24px] font-bold">
          {locale === 'zh' ? `未找到软件包：${packageId}` : `Package not found: ${packageId}`}
        </h1>
        <p className="text-[14px]" style={{ color: 'var(--muted)' }}>
          {locale === 'zh'
            ? '该包可能尚未收录进微软官方源，也没有匹配的活跃在审 PR。'
            : 'This package is neither in the published Microsoft catalog nor in the active PR queue.'}
        </p>
        <div className="flex justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => onNavigate({ name: 'packages' })}
            className="h-10 px-5 rounded-xl text-[13px] font-semibold text-white cursor-pointer"
            style={{ background: 'var(--brand)' }}
          >
            {locale === 'zh' ? '浏览软件库' : 'Browse Catalog'}
          </button>
          <button
            type="button"
            onClick={() => onNavigate({ name: 'home' })}
            className="h-10 px-5 rounded-xl text-[13px] font-semibold cursor-pointer"
            style={{ background: 'var(--s1)' }}
          >
            {locale === 'zh' ? '返回首页' : 'Back Home'}
          </button>
        </div>
      </div>
    );
  }

  const { package: pkg, manifest, inflightPrs, recentMergedPrs, relatedPackages } = data;
  const activePr = inflightPrs[0] ?? null;
  const inPack = selectedPackSet.has(pkg.id);
  const installCmd = (() => {
    if (!pkg.latestVersion && activePr) {
      return `gh pr checkout ${activePr.prNumber} -R microsoft/winget-pkgs`;
    }
    const sub = optUpgrade ? 'upgrade' : 'install';
    const args = ['-e', '--id', pkg.id];
    if (optUserScope) args.push('--scope', 'user');
    if (optSilent) {
      args.push('--silent', '--accept-package-agreements', '--accept-source-agreements');
    }
    if (optCustomDir && customDirPath.trim()) {
      args.push('--location', `"${customDirPath.trim().replace(/"/g, '')}"`);
    }
    return `winget ${sub} ${args.join(' ')}`;
  })();

  const pkgUrl = `https://winget.zktww.cn/p/${encodeURIComponent(pkg.id)}`;
  const pkgBadgeUrl = `https://winget.zktww.cn/badge/pkg/${encodeURIComponent(pkg.id)}.svg`;
  const pkgBadgeMd = `[![WinGet](${pkgBadgeUrl})](${pkgUrl})`;
  const pkgBadgeHtml = `<a href="${pkgUrl}"><img src="${pkgBadgeUrl}" alt="WinGet ${pkg.id}" /></a>`;

  const cleanHost = (() => {
    if (!manifest?.homepage) return null;
    try {
      return new URL(manifest.homepage).hostname.replace(/^www\./, '');
    } catch {
      return manifest.homepage;
    }
  })();

  const shaShort = manifest?.sampleSha256
    ? `${manifest.sampleSha256.slice(0, 8)}…${manifest.sampleSha256.slice(-4)}`
    : '—';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="text-[12px] mb-5 flex flex-wrap items-center gap-1.5" style={{ color: 'var(--muted)' }}>
        <SpaLink
          to={{ name: 'home' }}
          locale={locale}
          onNavigate={onNavigate}
          className="cursor-pointer hover:underline"
        >
          {locale === 'zh' ? '首页' : 'Home'}
        </SpaLink>
        <span>/</span>
        <SpaLink
          to={{ name: 'packages', category: pkg.category }}
          locale={locale}
          onNavigate={onNavigate}
          className="cursor-pointer hover:underline"
        >
          {categoryLabel(pkg.category, locale)}
        </SpaLink>
        <span>/</span>
        <span className="mono truncate">{pkg.id}</span>
      </nav>

      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-start gap-5 sm:gap-6">
        <AppAvatar
          id={pkg.id}
          name={pkg.name}
          unlisted={!pkg.latestVersion}
          size="lg"
        />
        <div className="flex-1 min-w-0">
          <h1 className="text-[26px] sm:text-[32px] font-bold tracking-[-0.02em] leading-tight">
            {pkg.name}
          </h1>
          <div className="text-[13px] mt-1 flex flex-wrap items-center gap-x-2 gap-y-1" style={{ color: 'var(--muted)' }}>
            <SpaLink
              to={{ name: 'packages', publisher: pkg.publisher }}
              locale={locale}
              onNavigate={onNavigate}
              className="font-medium hover:underline cursor-pointer"
              style={{ color: 'var(--brand)' }}
              title={
                locale === 'zh'
                  ? `查看 ${pkg.publisher} 旗下全部软件`
                  : `View all packages by ${pkg.publisher}`
              }
            >
              {pkg.publisher}
            </SpaLink>
            <span>·</span>
            <span className="mono">{pkg.id}</span>
            {manifest?.license ? (
              <>
                <span>·</span>
                <span>{manifest.license}</span>
              </>
            ) : null}
          </div>

          {manifest?.shortDescription ? (
            <p className="mt-3 text-[14px] max-w-2xl leading-relaxed">
              {manifest.shortDescription}
            </p>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {pkg.latestVersion ? (
              <span className="px-2.5 py-1 rounded-full text-[12px] font-medium tint-ok">
                ● {locale === 'zh' ? `线上正式版 v${pkg.latestVersion}` : `Published v${pkg.latestVersion}`}
              </span>
            ) : (
              <span className="px-2.5 py-1 rounded-full text-[12px] font-medium tint-warn">
                🌱 {locale === 'zh' ? '新包待收录' : 'New package pending'}
              </span>
            )}

            {activePr ? (
              <SpaLink
                to={{ name: 'pr', num: activePr.prNumber }}
                locale={locale}
                onNavigate={onNavigate}
                className="px-2.5 py-1 rounded-full text-[12px] font-medium tint-brand cursor-pointer hover:opacity-90"
              >
                ⚡{' '}
                {locale === 'zh'
                  ? `v${activePr.targetVersion ?? '?'} 审核中 · 预计 ${formatEtaRange(activePr, locale).full} →`
                  : `v${activePr.targetVersion ?? '?'} in review · ${formatEtaRange(activePr, locale).full} →`}
              </SpaLink>
            ) : null}

            {avgWaitMinutes ? (
              <span
                className="px-2.5 py-1 rounded-full text-[12px]"
                style={{ background: 'var(--s1)', color: 'var(--muted)' }}
              >
                {locale === 'zh'
                  ? `平均过审 ${formatDuration(avgWaitMinutes, locale)}`
                  : `Avg review ${formatDuration(avgWaitMinutes, locale)}`}
              </span>
            ) : null}

            {pkg.moniker ? (
              <span
                className="px-2.5 py-1 rounded-full text-[12px] mono"
                style={{ background: 'var(--s1)', color: 'var(--muted)' }}
              >
                moniker: {pkg.moniker}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* High-contrast Install Command Bar */}
      <div
        className="mt-7 sm:mt-8 rounded-2xl p-2 pl-4 sm:pl-5 flex flex-wrap sm:flex-nowrap items-center gap-2.5 sm:gap-3"
        style={{ background: '#051026', color: '#F1F5F9' }}
      >
        <span className="mono text-[14px] sm:text-[15px] opacity-55 shrink-0">$</span>
        <span className="mono text-[13px] sm:text-[15px] flex-1 min-w-[180px] truncate select-all">
          {installCmd}
        </span>
        <div className="flex items-center gap-2 w-full sm:w-auto justify-end shrink-0">
          <CopyButton
            text={installCmd}
            label={locale === 'zh' ? '复制命令' : 'Copy'}
            locale={locale}
            onCopied={() =>
              onToast(locale === 'zh' ? '安装命令已复制' : 'Install command copied')
            }
            className="flex-1 sm:flex-none h-10 px-4 rounded-xl text-[13px] font-semibold text-white bg-[#155CE8] hover:bg-[#318EFD]"
          />
          {pkg.latestVersion ? (
            <button
              type="button"
              onClick={() => {
                onTogglePack(pkg.id);
                onToast(
                  inPack
                    ? locale === 'zh'
                      ? '已从装机单移除'
                      : 'Removed from pack'
                    : locale === 'zh'
                      ? '已加入装机单'
                      : 'Added to install pack'
                );
              }}
              className="flex-1 sm:flex-none h-10 px-4 rounded-xl text-[13px] font-semibold cursor-pointer transition-colors"
              style={{
                background: inPack ? 'rgba(34, 197, 139, 0.22)' : 'rgba(255, 255, 255, 0.12)',
                color: inPack ? '#34D399' : '#FFFFFF'
              }}
            >
              {inPack
                ? locale === 'zh'
                  ? '✓ 已在装机单'
                  : '✓ In Pack'
                : locale === 'zh'
                  ? '+ 装机单'
                  : '+ Pack'}
            </button>
          ) : null}
        </div>
      </div>

      {/* Interactive Winget Parameter Capsules */}
      {pkg.latestVersion ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[12px]">
          <span style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '可选参数：' : 'Options:'}
          </span>
          {(
            [
              {
                active: optSilent,
                toggle: () => setOptSilent((v) => !v),
                zh: '⚡ 静默安装 (--silent)',
                en: '⚡ Silent (--silent)'
              },
              {
                active: optUserScope,
                toggle: () => setOptUserScope((v) => !v),
                zh: '👤 免管理员 (--scope user)',
                en: '👤 User Scope (--scope user)'
              },
              {
                active: optCustomDir,
                toggle: () => setOptCustomDir((v) => !v),
                zh: '📁 自定义路径 (--location)',
                en: '📁 Custom Path (--location)'
              },
              {
                active: optUpgrade,
                toggle: () => setOptUpgrade((v) => !v),
                zh: '🔄 仅升级 (upgrade)',
                en: '🔄 Upgrade Only'
              }
            ] as const
          ).map((pill) => (
            <button
              key={pill.en}
              type="button"
              onClick={pill.toggle}
              className="px-2.5 py-1 rounded-full cursor-pointer transition-colors font-medium"
              style={{
                background: pill.active ? 'var(--brand)' : 'var(--s1)',
                color: pill.active ? '#FFFFFF' : 'var(--ink)'
              }}
            >
              {locale === 'zh' ? pill.zh : pill.en}
            </button>
          ))}

          {optCustomDir ? (
            <input
              value={customDirPath}
              onChange={(e) => setCustomDirPath(e.target.value)}
              placeholder="D:\Apps\..."
              aria-label="Custom install directory"
              className="h-7 px-2.5 rounded-lg mono text-[12px] outline-none w-48 sm:w-56"
              style={{ background: 'var(--s1)', border: '1px solid var(--line)' }}
            />
          ) : null}
        </div>
      ) : null}

      {/* 4 Metadata Surface Cards */}
      <div className="mt-6 sm:mt-8 grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-2xl p-4" style={{ background: 'var(--s1)' }}>
          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '安装器类型' : 'Installer'}
          </div>
          <div className="mt-1 font-semibold mono uppercase text-[14px]">
            {manifest?.installerType ?? (pkg.latestVersion ? 'WinGet' : 'Pending')}
          </div>
        </div>

        <div className="rounded-2xl p-4" style={{ background: 'var(--s1)' }}>
          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '支持架构' : 'Architectures'}
          </div>
          <div className="mt-1 font-semibold mono text-[14px] truncate">
            {manifest?.architectures && manifest.architectures.length > 0
              ? manifest.architectures.join(' · ')
              : 'x64'}
          </div>
        </div>

        <div className="rounded-2xl p-4" style={{ background: 'var(--s1)' }}>
          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '软件官网' : 'Homepage'}
          </div>
          {manifest?.homepage && cleanHost ? (
            <a
              href={manifest.homepage}
              target="_blank"
              rel="noreferrer"
              className="mt-1 font-semibold text-[14px] block truncate hover:underline"
              style={{ color: 'var(--brand)' }}
            >
              {cleanHost} ↗
            </a>
          ) : (
            <div className="mt-1 font-semibold text-[14px]" style={{ color: 'var(--muted)' }}>
              —
            </div>
          )}
        </div>

        <div className="rounded-2xl p-4" style={{ background: 'var(--s1)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
              SHA256
            </span>
            {manifest?.sampleSha256 ? (
              <CopyButton
                text={manifest.sampleSha256}
                label={locale === 'zh' ? '复制' : 'Copy'}
                locale={locale}
                className="text-[11px] font-medium text-[var(--brand)] hover:underline"
              />
            ) : null}
          </div>
          <div className="mt-1 font-semibold mono text-[13px] truncate" title={manifest?.sampleSha256 ?? ''}>
            {shaShort}
          </div>
        </div>
      </div>

      {/* Official Direct Installer Downloads & Multi-Arch SHA256 Table */}
      {(() => {
        const installerRows: ManifestInstallerItem[] =
          manifest?.installers && manifest.installers.length > 0
            ? manifest.installers
            : manifest?.sampleInstallerUrl
              ? [
                  {
                    architecture: manifest.architectures?.[0] ?? 'x64',
                    installerType: manifest.installerType,
                    scope: null,
                    installerLocale: null,
                    installerUrl: manifest.sampleInstallerUrl,
                    installerSha256: manifest.sampleSha256
                  }
                ]
              : [];

        if (installerRows.length === 0) return null;

        const parseDownloadMeta = (rawUrl: string) => {
          try {
            const u = new URL(rawUrl);
            const host = u.hostname.replace(/^www\./, '');
            const lastSeg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
            return { host, fileName: lastSeg || host };
          } catch {
            return { host: '', fileName: rawUrl };
          }
        };

        return (
          <div className="mt-8">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="text-[15px] font-semibold">
                {locale === 'zh' ? '官方原版安装包直链下载' : 'Official Direct Installer Downloads'}
                <span className="text-[12px] font-normal ml-2" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh'
                    ? '源自微软 winget-pkgs 清单校验直链，免客户端直接下载'
                    : 'Verified upstream vendor URLs & SHA256 from winget-pkgs'}
                </span>
              </h2>
              {manifest?.manifestPath ? (
                <a
                  href={`https://github.com/microsoft/winget-pkgs/tree/master/${manifest.manifestPath}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[12px] font-medium hover:underline"
                  style={{ color: 'var(--brand)' }}
                >
                  {locale === 'zh' ? '查看 YAML 源清单 ↗' : 'Manifest YAML ↗'}
                </a>
              ) : null}
            </div>

            <div className="rounded-2xl overflow-hidden divide-y divide-[var(--line)]" style={{ background: 'var(--s1)' }}>
              {installerRows.map((inst) => {
                const { host, fileName } = parseDownloadMeta(inst.installerUrl);
                const shortHash = inst.installerSha256
                  ? `${inst.installerSha256.slice(0, 8)}…${inst.installerSha256.slice(-6)}`
                  : null;
                return (
                  <div
                    key={`${inst.architecture}-${inst.installerType}-${inst.scope}-${inst.installerUrl}`}
                    className="px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 text-[12.5px]"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span
                        className={`mono px-2 py-0.5 rounded-md text-[11.5px] font-semibold uppercase shrink-0 ${
                          inst.architecture === 'arm64' ? 'tint-ok' : 'tint-brand'
                        }`}
                      >
                        {inst.architecture}
                      </span>
                      {inst.installerType ? (
                        <span
                          className="mono px-2 py-0.5 rounded-md text-[11px] uppercase shrink-0"
                          style={{ background: 'var(--s0)', color: 'var(--muted)' }}
                        >
                          {inst.installerType}
                        </span>
                      ) : null}
                      {inst.scope ? (
                        <span
                          className="mono px-1.5 py-0.5 rounded text-[11px] shrink-0"
                          style={{ background: 'var(--s0)', color: 'var(--muted)' }}
                        >
                          {inst.scope}
                        </span>
                      ) : null}
                      {inst.installerLocale ? (
                        <span
                          className="mono px-1.5 py-0.5 rounded text-[11px] shrink-0"
                          style={{ background: 'var(--s0)', color: 'var(--muted)' }}
                        >
                          {inst.installerLocale}
                        </span>
                      ) : null}
                      <div className="min-w-0 truncate ml-1" title={inst.installerUrl}>
                        <span className="font-medium truncate">{fileName}</span>
                        {host && host !== fileName ? (
                          <span className="mono text-[11px] ml-1.5" style={{ color: 'var(--muted)' }}>
                            ({host})
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto justify-end">
                      {inst.installerSha256 && shortHash ? (
                        <CopyButton
                          text={inst.installerSha256}
                          label={`SHA256: ${shortHash}`}
                          locale={locale}
                          title={inst.installerSha256}
                          onCopied={() =>
                            onToast(locale === 'zh' ? 'SHA256 校验值已复制' : 'SHA256 copied')
                          }
                          className="h-8 px-2.5 rounded-lg mono text-[11px] bg-[var(--s0)] hover:opacity-90"
                        />
                      ) : null}
                      <a
                        href={inst.installerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="h-8 px-3 rounded-lg text-[12px] font-semibold text-white inline-flex items-center gap-1 hover:opacity-95 shrink-0"
                        style={{ background: 'var(--brand)' }}
                      >
                        ⬇ {locale === 'zh' ? '官方直链' : 'Download'}
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Active In-Flight PRs Banner (if any) */}
      {inflightPrs.length > 0 ? (
        <div className="mt-8">
          <h2 className="mb-3 text-[15px] font-semibold">
            {locale === 'zh' ? '当前在审 PR' : 'Active In-Flight PRs'}
          </h2>
          <div className="space-y-2">
            {inflightPrs.map((pr) => (
              <button
                key={pr.prNumber}
                type="button"
                onClick={() => onNavigate({ name: 'pr', num: pr.prNumber })}
                className="w-full rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 card-hover cursor-pointer text-left"
                style={{ background: 'var(--s1)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="mono font-semibold" style={{ color: 'var(--brand)' }}>
                      #{pr.prNumber}
                    </span>
                    <span className="font-semibold truncate">{pr.title}</span>
                  </div>
                  <div className="text-[12px] mt-1" style={{ color: 'var(--muted)' }}>
                    @{pr.author} · {formatRelativeAgo(pr.createdAt, locale)}{' '}
                    {locale === 'zh' ? '提交' : 'opened'}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <InflightStatusPill pr={pr} locale={locale} />
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--brand)' }}>
                    {locale === 'zh' ? '查看进度 →' : 'Inspect →'}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Version Timeline */}
      <div className="mt-9 sm:mt-10">
        <div className="flex items-center justify-between gap-2 mb-4">
          <h2 className="text-[15px] font-semibold">
            {locale === 'zh' ? '版本时间线 ' : 'Version Timeline '}
            <span className="text-[12px] font-normal ml-1" style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '提交 → 合并上线耗时' : 'PR Submit → Merge Wait'}
            </span>
          </h2>
          {manifest?.releaseNotesUrl ? (
            <a
              href={manifest.releaseNotesUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[12px] font-medium hover:underline"
              style={{ color: 'var(--brand)' }}
            >
              Release Notes ↗
            </a>
          ) : null}
        </div>

        {recentMergedPrs.length > 0 ? (
          <div className="rounded-2xl p-5 space-y-3" style={{ background: 'var(--s1)' }}>
            {recentMergedPrs.map((m) => {
              const pct = Math.min(100, Math.max(8, Math.round((m.waitMinutes / maxTimelineMinutes) * 100)));
              const barColor = m.waitMinutes <= 240 ? 'var(--ok)' : 'var(--warn)';
              return (
                <div key={m.prNumber} className="flex items-center gap-3 sm:gap-4">
                  <a
                    href={m.htmlUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mono w-20 sm:w-24 text-[13px] truncate hover:underline shrink-0"
                    title={m.title}
                  >
                    {m.targetVersion ?? `#${m.prNumber}`}
                  </a>
                  <div
                    className="flex-1 h-2.5 rounded-full overflow-hidden"
                    style={{ background: 'var(--s2)' }}
                  >
                    <div
                      className="h-2.5 rounded-full"
                      style={{ width: `${pct}%`, background: barColor }}
                    />
                  </div>
                  <span
                    className="mono text-[12px] w-20 text-right shrink-0"
                    style={{ color: 'var(--muted)' }}
                  >
                    {formatDuration(m.waitMinutes, locale)}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            className="rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3 text-[13px]"
            style={{ background: 'var(--s1)', color: 'var(--muted)' }}
          >
            <span>
              {pkg.latestVersion
                ? locale === 'zh'
                  ? `当前线上稳定版本为 v${pkg.latestVersion}，近期暂无新的版本变更记录。`
                  : `Currently published at v${pkg.latestVersion} on Microsoft CDN.`
                : locale === 'zh'
                  ? '该包为首次提交的新软件，合并后将在此记录历次版本过审耗时。'
                  : 'First-time package submission; version merge history will appear once published.'}
            </span>
            {manifest?.manifestPath ? (
              <a
                href={`https://github.com/microsoft/winget-pkgs/tree/master/${manifest.manifestPath}`}
                target="_blank"
                rel="noreferrer"
                className="font-medium hover:underline"
                style={{ color: 'var(--brand)' }}
              >
                {locale === 'zh' ? '查看官方 YAML 清单 ↗' : 'View YAML Manifest ↗'}
              </a>
            ) : null}
          </div>
        )}
      </div>

      {/* Permanent README Version Badge Card */}
      <div
        className="mt-8 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        style={{ background: 'var(--s1)' }}
      >
        <div className="min-w-0 space-y-2 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[13px] font-semibold">
              {locale === 'zh' ? 'README 实时版本徽章' : 'Live README Version Badge'}
            </span>
            <img
              src={`/badge/pkg/${encodeURIComponent(pkg.id)}.svg`}
              alt={`winget ${pkg.id} badge`}
              height={20}
              className="h-[20px] w-auto rounded-[3px]"
            />
          </div>
          <div
            className="mono text-[11.5px] px-3 py-2 rounded-xl truncate select-all"
            style={{ background: 'var(--s0)', color: 'var(--muted)' }}
          >
            {pkgBadgeMd}
          </div>
          <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? '嵌入开源仓库 README，微软官方源每次更新版本号自动同步（待收录新包排队期自动显示实时位次）。'
              : 'Embed in your GitHub README — auto-updates whenever a new version lands on Microsoft CDN.'}
          </div>
        </div>

        <div className="flex sm:flex-col items-center sm:items-stretch gap-2 shrink-0">
          <CopyButton
            text={pkgBadgeMd}
            label={locale === 'zh' ? '复制 Markdown' : 'Copy Markdown'}
            locale={locale}
            onCopied={() =>
              onToast(locale === 'zh' ? 'README 徽章 Markdown 已复制' : 'Badge Markdown copied')
            }
            className="h-8 px-3.5 rounded-lg text-[12px] font-semibold text-white bg-[var(--brand)]"
          />
          <CopyButton
            text={pkgBadgeHtml}
            label={locale === 'zh' ? '复制 HTML' : 'Copy HTML'}
            locale={locale}
            onCopied={() =>
              onToast(locale === 'zh' ? '徽章 HTML 已复制' : 'Badge HTML copied')
            }
            className="h-8 px-3.5 rounded-lg text-[12px] font-semibold bg-[var(--s0)]"
          />
        </div>
      </div>

      {/* Tags & CLI Commands */}
      {(pkg.tags.length > 0 || pkg.commands.length > 0) ? (
        <div className="mt-6 flex flex-wrap items-center gap-1.5">
          {pkg.commands.map((cmd) => (
            <span
              key={`cmd-${cmd}`}
              className="px-2.5 py-1 rounded-lg text-[11px] mono tint-brand"
            >
              cli: {cmd}
            </span>
          ))}
          {pkg.tags.map((tag) => (
            <SpaLink
              key={`tag-${tag}`}
              to={{ name: 'packages', q: tag }}
              locale={locale}
              onNavigate={onNavigate}
              className="px-2.5 py-1 rounded-lg text-[11px] mono cursor-pointer card-hover"
              style={{ background: 'var(--s1)', color: 'var(--muted)' }}
            >
              #{tag}
            </SpaLink>
          ))}
        </div>
      ) : null}

      {/* Related Packages */}
      {relatedPackages.length > 0 ? (
        <div className="mt-10">
          <h2 className="mb-4 text-[15px] font-semibold">
            {locale === 'zh'
              ? `装了 ${pkg.name} 的人也装了`
              : `People who installed ${pkg.name} also installed`}
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
            {relatedPackages.map((rel) => (
              <SpaLink
                key={rel.id}
                to={{ name: 'package', id: rel.id }}
                locale={locale}
                onNavigate={onNavigate}
                className="rounded-2xl p-4 text-left card-hover cursor-pointer flex flex-col justify-between gap-2"
                style={{ background: 'var(--s1)' }}
              >
                <div className="flex items-center gap-2.5">
                  <AppAvatar id={rel.id} name={rel.name} size="sm" />
                  <b className="text-[13px] font-semibold line-clamp-1">{rel.name}</b>
                </div>
                <div>
                  <div className="text-[11px] mono truncate" style={{ color: 'var(--muted)' }}>
                    {rel.id}
                  </div>
                  {rel.latestVersion ? (
                    <div className="text-[11px] mono mt-1" style={{ color: 'var(--ok)' }}>
                      v{rel.latestVersion}
                    </div>
                  ) : null}
                </div>
              </SpaLink>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
