import { DiscoveryShelf } from '../components/DiscoveryShelf';
import { guidesForPackage } from '../../shared/guides';
import { getLibrary, saveLibrary, recordVisit } from '../lib/packageLibrary';
import { rememberFirstWatch, type WatchedPrEntry } from '../lib/tracking';
import { pinMigrationVersion } from '../lib/migration';
import { ReleasePanel } from '../components/ReleasePanel';
import { newerVersion } from '../../shared/publication';
import { installCommand, queryVersionsCommand } from '../../shared/wingetCommand';
import { selectRelease, type ReleaseFocus, type ReleaseSource } from '../../shared/release';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ManifestInstallerItem,
  ManifestMetadata,
  PackageDetailResponse,
  PackageVersionsResponse
} from '../../shared/types';
import {
  categoryLabel,
  formatDuration,
  formatRelativeAgo,
  type Locale
} from '../i18n';
import { AppAvatar } from '../components/AppAvatar';
import { CopyButton } from '../components/CopyButton';
import { MaintainerAutomationCard } from '../components/MaintainerAutomationCard';
import { SpaLink } from '../components/SpaLink';
import { InflightStatusPill } from '../components/StatusPill';
import { trackEvent } from '../lib/analytics';
import type { RouteState } from '../lib/router';

interface PackageDetailViewProps extends ReleaseFocus {
  watchedPrs: WatchedPrEntry[];
  onToggleWatch: (source: ReleaseSource) => void;
  packageId: string;
  locale: Locale;
  selectedPackSet: Set<string>;
  onTogglePack: (id: string) => void;
  onNavigate: (route: RouteState) => void;
  onToast: (msg: string) => void;
}

export function PackageDetailView({
  packageId,
  target,
  pr,
  watchedPrs,
  onToggleWatch,
  locale,
  selectedPackSet,
  onTogglePack,
  onNavigate,
  onToast
}: PackageDetailViewProps) {
  const [favorite, setFavorite] = useState(false);
  const [data, setData] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Lazy historical version switcher state (0 GitHub API calls on initial page load / crawler visits)
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [versionList, setVersionList] = useState<string[] | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionPickerOpen, setVersionPickerOpen] = useState(false);
  const [versionFilter, setVersionFilter] = useState('');
  const [historicalManifest, setHistoricalManifest] = useState<ManifestMetadata | null>(null);
  const [historicalLoading, setHistoricalLoading] = useState(false);
  const versionPickerRef = useRef<HTMLDivElement | null>(null);

  // Badge style & Release Notes expansion
  const [badgeStyle, setBadgeStyle] = useState<'flat' | 'flat-square'>('flat');
  const [notesExpanded, setNotesExpanded] = useState(false);

  const triggerRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  // Interactive winget install flags
  const [optSilent, setOptSilent] = useState(false);
  const [optUserScope, setOptUserScope] = useState(false);
  const [optCustomDir, setOptCustomDir] = useState(false);
  const [customDirPath, setCustomDirPath] = useState('');
  const [optUpgrade, setOptUpgrade] = useState(false);
  const [checking, setChecking] = useState<boolean>();

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let finished = false;
    let hasSummary = false;
    const url = `/api/packages/${encodeURIComponent(packageId)}`;
    const detailUrl = pr ? `${url}?pr=${pr}` : url;
    const init = {signal: controller.signal};
    setLoading(true);
    setChecking(undefined);
    setNotFound(false);
    setLoadError(false);
    setSelectedVersion(null);
    setVersionList(null);
    setVersionsLoading(false);
    setVersionPickerOpen(false);
    setVersionFilter('');
    setHistoricalManifest(null);
    setHistoricalLoading(false);
    setNotesExpanded(false);

    // A fast complete response avoids a second request. Slow upstream metadata
    // must not delay the catalog version and install command.
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(url + '?summary=1', init);
        if (!res.ok || res.status === 204) return;
        const summary = await res.json() as PackageDetailResponse;
        if (!finished && !cancelled && summary.package.latestVersion) {
          setData(summary);
          hasSummary = true;
          setLoading(false);
        }
      } catch { /* The full request handles errors. */ }
    }, 180);

    (async () => {
      try {
        let res = await fetch(detailUrl, init);
        if (!res.ok && res.status !== 404) {
          await new Promise((r) => window.setTimeout(r, 350));
          if (cancelled) return;
          res = await fetch(detailUrl, init);
        }
        if (res.status === 404) {
          if (!cancelled && !hasSummary) {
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
        if (!cancelled && !hasSummary) {
          setData(null);
          setLoadError(true);
        }
      } finally {
        finished = true;
        window.clearTimeout(timer);
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      window.clearTimeout(timer);
      controller.abort();
      cancelled = true;
    };
  }, [packageId, pr, reloadNonce]);

  // A visit must not acknowledge a tracked version change.
  useEffect(() => {
    const pkg = data?.package;
    if (!pkg?.latestVersion) return;
    setFavorite(recordVisit(pkg.id, pkg.name, pkg.latestVersion));
  }, [data?.package.id, data?.package.latestVersion]);

  // Close version picker popover on outside click
  useEffect(() => {
    if (!versionPickerOpen) return;
    const onDocMouseDown = (ev: MouseEvent) => {
      if (
        versionPickerRef.current &&
        ev.target instanceof Node &&
        !versionPickerRef.current.contains(ev.target)
      ) {
        setVersionPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [versionPickerOpen]);

  // Fetch version-specific YAML manifest (0 GitHub API quota via raw.githubusercontent.com) when older version chosen
  useEffect(() => {
    const latest = data?.package.latestVersion ?? null;
    if (!data || !selectedVersion || selectedVersion === latest) {
      setHistoricalManifest(null);
      setHistoricalLoading(false);
      return;
    }
    let cancelled = false;
    setHistoricalManifest(null);
    setHistoricalLoading(true);
    (async () => {
      try {
        const res = await fetch(
          `/api/packages/${encodeURIComponent(data.package.id)}/manifest?version=${encodeURIComponent(selectedVersion)}`
        );
        if (!res.ok) throw new Error('Historical manifest fetch failed');
        const json = (await res.json()) as { manifest: ManifestMetadata };
        if (!cancelled) setHistoricalManifest(json.manifest ?? null);
      } catch {
        if (!cancelled) setHistoricalManifest(null);
      } finally {
        if (!cancelled) setHistoricalLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data, selectedVersion]);

  const handleToggleVersionPicker = useCallback(async () => {
    const nextOpen = !versionPickerOpen;
    setVersionPickerOpen(nextOpen);
    if (!nextOpen || versionList !== null || versionsLoading || !data?.package.latestVersion) {
      return;
    }
    setVersionsLoading(true);
    try {
      const res = await fetch(
        `/api/packages/${encodeURIComponent(data.package.id)}/versions`
      );
      if (res.ok) {
        const json = (await res.json()) as PackageVersionsResponse;
        setVersionList(json.versions);
      } else {
        setVersionList(data.package.latestVersion ? [data.package.latestVersion] : []);
      }
    } catch {
      setVersionList(data.package.latestVersion ? [data.package.latestVersion] : []);
    } finally {
      setVersionsLoading(false);
    }
  }, [versionPickerOpen, versionList, versionsLoading, data]);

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
  const inPack = selectedPackSet.has(pkg.id);

  const isHistorical = Boolean(
    selectedVersion && pkg.latestVersion && selectedVersion !== pkg.latestVersion
  );
  const activeVersion = selectedVersion ?? pkg.latestVersion;
  const focus = selectRelease(data, { target: selectedVersion ?? target, pr: isHistorical ? undefined : pr });
  const sharePr = !focus.changed && !focus.stale && focus.state !== 'closed' && focus.source?.lane !== 'removal'
    ? focus.source : undefined;
  // A URL alone is not evidence for an install command or a generated publishing workflow.
  const shareTarget = sharePr?.targetVersion ?? (focus.target && focus.target !== activeVersion ? null : activeVersion);
  // Version-specific assets (direct download URLs, SHA256, YAML path, release notes) come strictly
  // from historicalManifest when viewing an older version so latest hashes never bleed into historical views.
  const activeManifest = isHistorical ? historicalManifest : manifest;

  // Use authoritative Git directory tree versions (plus published latestVersion before lazy fetch resolves)
  const mergedCandidateVersions = Array.from(
    new Set([pkg.latestVersion, ...(versionList ?? [])].filter((v): v is string => Boolean(v)))
  );
  const filteredVersions = versionFilter.trim()
    ? mergedCandidateVersions.filter((v) =>
        v.toLowerCase().includes(versionFilter.trim().toLowerCase())
      )
    : mergedCandidateVersions;

  const upgrading = optUpgrade && !isHistorical;
  const targetPassed = !!(target && pkg.latestVersion && newerVersion(pkg.latestVersion, target));
  const queryOnly = !pkg.latestVersion || (checking ?? (targetPassed && !isHistorical));
  const command = queryOnly ? queryVersionsCommand(pkg.id)
    : installCommand(pkg.id, activeVersion, {
      upgrade: upgrading, user: optUserScope, silent: optSilent,
      location: optCustomDir ? customDirPath : undefined
    });
  const zh = locale === 'zh';
  const actionLabel = queryOnly ? (zh ? '查询命令' : 'query command')
    : upgrading ? (zh ? '升级命令' : 'upgrade command') : (zh ? '安装命令' : 'install command');

  const badgeStyleQs = badgeStyle === 'flat-square' ? '?style=flat-square' : '';
  const pkgUrl = `https://winget.zktww.cn/p/${encodeURIComponent(pkg.id)}?ref=readme`;
  const pkgBadgeUrl = `https://winget.zktww.cn/badge/pkg/${encodeURIComponent(pkg.id)}.svg${badgeStyleQs}`;
  const pkgBadgePreviewSrc = `/badge/pkg/${encodeURIComponent(pkg.id)}.svg${badgeStyleQs}`;
  const pkgBadgeMd = `[![WinGet](${pkgBadgeUrl})](${pkgUrl})`;
  const pkgBadgeHtml = `<a href="${pkgUrl}"><img src="${pkgBadgeUrl}" alt="WinGet ${pkg.id}" height="20" /></a>`;

  const displayShortDescription =
    locale === 'zh'
      ? (activeManifest?.shortDescriptionZh ?? activeManifest?.shortDescription ?? null)
      : (activeManifest?.shortDescription ?? activeManifest?.shortDescriptionZh ?? null);

  const activeReleaseNotes =
    locale === 'zh'
      ? (activeManifest?.releaseNotesZh ?? activeManifest?.releaseNotes ?? null)
      : (activeManifest?.releaseNotes ?? activeManifest?.releaseNotesZh ?? null);

  // Merge SQLite commands2 + YAML Commands/PortableCommandAlias
  const allCommands = (() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of [...pkg.commands, ...(activeManifest?.commands ?? [])]) {
      const clean = raw.trim().replace(/\.exe$/i, '');
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      list.push(clean);
    }
    return list;
  })();

  // Build Trust & Install Behavior Badges from YAML manifest
  const trustBadges = (() => {
    const badges: Array<{ key: string; label: string; tone: 'ok' | 'brand' | 'warn' | 'neutral' }> =
      [];
    if (!activeManifest) return badges;

    const elev = (activeManifest.elevationRequirement ?? '').toLowerCase();
    const scopes = activeManifest.scopes ?? [];
    if (elev === 'elevationprohibited' || (scopes.includes('user') && elev !== 'elevationrequired')) {
      badges.push({
        key: 'user-scope',
        label: locale === 'zh' ? '🟢 支持免管理员 (User Scope)' : '🟢 User Scope (No UAC)',
        tone: 'ok'
      });
    } else if (elev === 'elevationrequired') {
      badges.push({
        key: 'uac-req',
        label: locale === 'zh' ? '🛡️ 需管理员权限 (UAC)' : '🛡️ Admin UAC Required',
        tone: 'warn'
      });
    } else if (elev === 'elevatesself') {
      badges.push({
        key: 'uac-self',
        label: locale === 'zh' ? '🛡️ 安装器自行提权 (UAC)' : '🛡️ Self-Elevating (UAC)',
        tone: 'neutral'
      });
    } else if (scopes.includes('machine')) {
      badges.push({
        key: 'machine-scope',
        label: locale === 'zh' ? '💻 系统级安装 (Machine)' : '💻 Machine Scope',
        tone: 'neutral'
      });
    }

    const iType = (activeManifest.installerType ?? '').toUpperCase();
    if (iType === 'PORTABLE' || iType === 'ZIP') {
      badges.push({
        key: 'portable',
        label: locale === 'zh' ? '📦 绿色便携版 (Portable)' : '📦 Portable Binary',
        tone: 'ok'
      });
    } else if (iType === 'MSIX' || iType === 'APPX') {
      badges.push({
        key: 'msix',
        label: locale === 'zh' ? '📦 MSIX 沙盒打包' : '📦 MSIX Packaged',
        tone: 'brand'
      });
    }

    if (activeManifest.upgradeBehavior === 'uninstallPrevious') {
      badges.push({
        key: 'upgrade-uninstall',
        label: locale === 'zh' ? '🔄 升级前先卸载旧版' : '🔄 Uninstalls previous on upgrade',
        tone: 'neutral'
      });
    }

    if (activeManifest.minimumOsVersion) {
      badges.push({
        key: 'min-os',
        label: `Windows ≥ ${activeManifest.minimumOsVersion}`,
        tone: 'neutral'
      });
    }

    if (activeManifest.releaseDate) {
      badges.push({
        key: 'rel-date',
        label:
          locale === 'zh'
            ? `📅 ${activeManifest.releaseDate} 发版`
            : `📅 Released ${activeManifest.releaseDate}`,
        tone: 'neutral'
      });
    }

    if (
      activeManifest.sampleInstallerUrl?.startsWith('https://') &&
      activeManifest.sampleSha256
    ) {
      badges.push({
        key: 'https-sha',
        label:
          locale === 'zh'
            ? 'HTTPS 链接 · 清单提供 SHA256'
            : 'HTTPS URL · SHA256 in manifest',
        tone: 'ok'
      });
    }

    return badges;
  })();

  const cleanHost = (() => {
    if (!activeManifest?.homepage) return null;
    try {
      return new URL(activeManifest.homepage).hostname.replace(/^www\./, '');
    } catch {
      return activeManifest.homepage;
    }
  })();

  const shaShort = activeManifest?.sampleSha256
    ? `${activeManifest.sampleSha256.slice(0, 8)}…${activeManifest.sampleSha256.slice(-4)}`
    : '—';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-5 py-4 sm:py-9">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="text-[12px] mb-3 sm:mb-5 flex flex-wrap items-center gap-1.5" style={{ color: 'var(--muted)' }}>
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
      <div className="flex items-start gap-3 sm:gap-6">
        <div className="hidden sm:block">
          <AppAvatar id={pkg.id} name={pkg.name} size="lg" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="sm:hidden">
              <AppAvatar id={pkg.id} name={pkg.name} size="sm" />
            </div>
            <h1 className="text-[24px] sm:text-[32px] font-bold tracking-[-0.02em] leading-tight [overflow-wrap:anywhere]">
              {!pkg.latestVersion
                ? locale === 'zh'
                  ? (activeManifest?.packageNameZh ?? activeManifest?.packageName ?? pkg.name)
                  : (activeManifest?.packageName ?? activeManifest?.packageNameZh ?? pkg.name)
                : pkg.name}
            </h1>
          </div>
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
            <span className="mono break-all">{pkg.id}</span>
            {pkg.latestVersion && <button type="button" className="cursor-pointer rounded-lg px-2 py-1 tint-brand"
              aria-pressed={favorite} onClick={() => {
                const entry = {id: pkg.id, name: pkg.name, version: pkg.latestVersion!, catalogUpdatedAt: data.catalogUpdatedAt, favorite: !favorite};
                if (saveLibrary([entry, ...getLibrary().filter(item => item.id !== pkg.id)])) {
                  setFavorite(!favorite);
                  if (!favorite) rememberFirstWatch();
                  trackEvent(favorite ? 'unwatch_package' : 'watch_package');
                  onToast(favorite ? (zh ? '已取消跟踪更新' : 'No longer following updates')
                    : (zh ? '仅在此浏览器保存，回访首页查看变化' : 'Saved in this browser. Return to Home for changes.'));
                } else onToast(locale === 'zh' ? '无法保存跟踪记录' : 'Storage unavailable');
              }}>
              {favorite ? (locale === 'zh' ? '✓ 已跟踪更新' : '✓ Following updates') : (locale === 'zh' ? '+ 跟踪更新' : '+ Follow updates')}
            </button>}
            {activeManifest?.license ? (
              <>
                <span>·</span>
                <span>{activeManifest.license}</span>
              </>
            ) : null}
          </div>

          {displayShortDescription ? (
            <p className="mt-2 text-[14px] max-w-2xl leading-relaxed line-clamp-3 sm:line-clamp-none">
              {displayShortDescription}
            </p>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {pkg.latestVersion ? (
              <div ref={versionPickerRef} className="relative inline-block">
                <button
                  type="button"
                  onClick={handleToggleVersionPicker}
                  className={`px-3 py-1 rounded-full text-[12px] font-medium cursor-pointer inline-flex items-center gap-1.5 transition-opacity hover:opacity-90 ${
                    isHistorical ? 'tint-warn' : 'tint-ok'
                  }`}
                  title={
                    locale === 'zh'
                      ? '点击查看或切换历史版本（支持回滚旧版命令与直链下载）'
                      : 'Click to switch historical versions'
                  }
                >
                  <span>
                    {isHistorical
                      ? locale === 'zh'
                        ? `🕒 历史版本 v${activeVersion}`
                        : `🕒 Historical v${activeVersion}`
                      : locale === 'zh'
                        ? `● 目录版 v${pkg.latestVersion}`
                        : `● Catalog v${pkg.latestVersion}`}
                  </span>
                  <span className="opacity-75 text-[11px]">
                    {locale === 'zh' ? '切换版本 ▾' : 'Versions ▾'}
                  </span>
                </button>

                {versionPickerOpen ? (
                  <div
                    className="absolute left-0 mt-2 w-64 rounded-2xl p-2.5 z-30 shadow-xl space-y-2"
                    style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
                  >
                    <div className="flex items-center justify-between px-1 text-[11.5px]">
                      <span className="font-semibold">
                        {locale === 'zh' ? '选择版本（安装命令与直链同步）' : 'Select Version'}
                      </span>
                      {versionsLoading ? (
                        <span className="mono text-[11px]" style={{ color: 'var(--brand)' }}>
                          {locale === 'zh' ? '拉取中…' : 'Loading…'}
                        </span>
                      ) : (
                        <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                          {mergedCandidateVersions.length}
                        </span>
                      )}
                    </div>

                    {mergedCandidateVersions.length > 6 ? (
                      <input
                        value={versionFilter}
                        onChange={(e) => setVersionFilter(e.target.value)}
                        placeholder={locale === 'zh' ? '筛选版本号…' : 'Filter versions…'}
                        className="w-full h-7 px-2.5 rounded-lg mono text-[12px] outline-none"
                        style={{ background: 'var(--s1)', border: '1px solid var(--line)' }}
                      />
                    ) : null}

                    <div className="max-h-56 overflow-y-auto space-y-0.5 pr-0.5">
                      {filteredVersions.map((ver) => {
                        const isLatest = ver === pkg.latestVersion;
                        const isSelected = ver === activeVersion;
                        return (
                          <button
                            key={ver}
                            type="button"
                            onClick={() => {
                              setSelectedVersion(isLatest ? null : ver);
                              setChecking(false);
                              setVersionPickerOpen(false);
                              trackEvent('switch_version', {
                                package_id: pkg.id,
                                version: ver,
                                is_latest: isLatest
                              });
                              if (!isLatest) {
                                onToast(
                                  locale === 'zh'
                                    ? `已切换至历史版本 v${ver}，安装命令与直链已同步更新`
                                    : `Switched to v${ver}`
                                );
                              }
                            }}
                            className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] mono flex items-center justify-between gap-2 cursor-pointer transition-colors"
                            style={{
                              background: isSelected ? 'var(--brand)' : 'transparent',
                              color: isSelected ? '#FFFFFF' : 'var(--ink)'
                            }}
                          >
                            <span className="truncate">v{ver}</span>
                            {isLatest ? (
                              <span
                                className="text-[10.5px] px-1.5 py-0.5 rounded font-sans shrink-0"
                                style={{
                                  background: isSelected
                                    ? 'rgba(255,255,255,0.2)'
                                    : 'var(--s1)',
                                  color: isSelected ? '#FFFFFF' : 'var(--ok)'
                                }}
                              >
                                {locale === 'zh' ? '最新' : 'latest'}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                      {!versionsLoading && filteredVersions.length === 0 ? (
                        <div className="py-3 text-center text-[12px]" style={{ color: 'var(--muted)' }}>
                          {locale === 'zh' ? '无匹配版本号' : 'No matching version'}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : focus.source?.mergedAt && focus.state !== 'closed' ? (
              <span className="px-2.5 py-1 rounded-full text-[12px] font-medium tint-ok">
                ✓{' '}
                {locale === 'zh'
                  ? `GitHub 已合并${focus.target ? ` v${focus.target}` : ''} · 等待微软 CDN 同步`
                  : `Merged${focus.target ? ` v${focus.target}` : ''} · Awaiting Microsoft CDN`}
              </span>
            ) : focus.source && focus.state !== 'closed' ? (
              <span className="px-2.5 py-1 rounded-full text-[12px] font-medium tint-warn">
                ⏳{' '}
                {locale === 'zh'
                  ? `首次收录审核中${focus.target ? ` (v${focus.target})` : ''}`
                  : `First submission in review${focus.target ? ` (v${focus.target})` : ''}`}
              </span>
            ) : (
              <span className="px-2.5 py-1 rounded-full text-[12px] font-medium tint-warn">
                🌱 {locale === 'zh' ? '暂无目录记录' : 'Not in catalog'}
              </span>
            )}

            {isHistorical && pkg.latestVersion ? (
              <button
                type="button"
                onClick={() => { setSelectedVersion(null); setChecking(undefined); }}
                className="px-2.5 py-1 rounded-full text-[12px] font-semibold cursor-pointer tint-brand"
              >
                ↩ {locale === 'zh' ? `切回最新版 v${pkg.latestVersion}` : `Back to latest v${pkg.latestVersion}`}
              </button>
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

      <ReleasePanel data={data} locale={locale} pr={isHistorical ? undefined : pr} target={selectedVersion ?? target} watchedPrs={watchedPrs}
        onToggleWatch={onToggleWatch} onNavigate={onNavigate} onToast={onToast} />

      <div className="mt-5 flex flex-wrap gap-2 justify-between items-center">
        <h2 className="font-semibold text-[15px]">{zh ? 'WinGet 命令' : 'WinGet command'}</h2>
        {pkg.latestVersion && <div className="flex rounded-xl p-1 gap-1 text-xs font-medium" style={{background:'var(--s1)'}}>
          {[false,true].map(check => <button key={String(check)} type="button" aria-pressed={check === queryOnly}
            onClick={() => setChecking(check)}
            className={`px-3 py-2 rounded-lg cursor-pointer ${check === queryOnly ? 'tint-brand' : ''}`}>
            {check ? (zh ? '本机核对' : 'Check locally') : upgrading ? (zh ? '指定版升级' : 'Upgrade version')
              : (zh ? '指定版安装' : 'Install version')}
          </button>)}
        </div>}
      </div>
      <div className="mt-2 rounded-2xl p-3 sm:pl-5 flex flex-wrap md:flex-nowrap items-center gap-3"
        style={{ background: '#051026', color: '#F1F5F9' }}>
        {command ? <code className="mono text-[13px] leading-relaxed sm:text-sm flex-auto min-w-0 break-words [overflow-wrap:anywhere] select-all">
          {command}
        </code> : <span role="alert" className="text-sm flex-1">
          {optCustomDir && !queryOnly ? (zh ? '请输入完整的 Windows 目录，如 D:\\Apps\\Tools。' : 'Enter a valid absolute Windows path.')
            : (zh ? '此包 ID 或版本含特殊字符，请手动核对。' : 'This ID or version needs manual verification.')}
        </span>}
        <div className="flex items-center gap-2 w-full md:w-auto justify-end shrink-0">
          {command && <CopyButton
            key={command} text={command} label={zh ? '复制' + actionLabel : 'Copy ' + actionLabel}
            locale={locale} analyticsEvent={queryOnly ? 'copy_query_cmd' : 'copy_install_cmd'}
            analyticsParams={{package_id:pkg.id,historical:isHistorical,source:'detail'}}
            onCopied={() => onToast(zh ? actionLabel + '已复制' : 'Copied ' + actionLabel)}
            className="flex-1 md:flex-none min-h-10 px-3 rounded-xl text-[13px] font-semibold text-white bg-[#155CE8] hover:bg-[#318EFD]"
          />}
          {pkg.latestVersion && !queryOnly && (
            <button type="button"
              onClick={() => {
                if (isHistorical && selectedVersion) {
                  if (!pinMigrationVersion(pkg.id, selectedVersion)) {
                    onToast(zh ? '无法保存指定版本，请检查浏览器存储。' : 'Could not save this version. Check browser storage.');
                    return;
                  }
                  onToast(zh ? '指定版本已保存到换机助手' : 'Pinned in migration plan');
                  onNavigate({name:'pack',ids:[]});
                  return;
                }
                onTogglePack(pkg.id);
              }}
              className="flex-1 md:flex-none min-h-10 px-3 rounded-xl text-[13px] font-semibold cursor-pointer transition-colors"
              style={{background:'rgba(255,255,255,0.12)',color:inPack && !isHistorical ? '#34D399' : '#FFFFFF'}}>
              {isHistorical ? (zh ? '保存到换机助手' : 'Save to migration plan')
                : inPack ? (zh ? '✓ 已在装机单' : '✓ In pack') : (zh ? '+ 装机单' : '+ Pack')}
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 text-xs leading-relaxed" style={{color:'var(--muted)'}}>
        {queryOnly
          ? !pkg.latestVersion && focus.source?.mergedAt && focus.state !== 'closed'
            ? zh
              ? '微软官方 CDN 目录同步完成后，此处将自动切换为 winget install 安装命令；你也可以用上方命令在终端核对本机源是否已刷出新包，或直接使用下方官方原版安装包直链。'
              : "Switches to winget install automatically once Microsoft's CDN index syncs. Until then, run the command above to check your local source or download the official installer below."
            : zh
              ? '在 Windows 终端查询本机源可用的版本。网页不会读取本机安装状态。'
              : 'Run in Windows Terminal to check available versions. This site cannot read your installed apps.'
          : isHistorical ? (zh ? '这是历史清单，指定版本可能已下架。请先在本机核对。'
            : 'This is a historical manifest. Check locally before installing.')
          : (zh ? '命令指定当前目录版本。装机单默认跟随最新版本，安装前请在本机核对。'
            : 'The command pins the catalog version. Packs follow latest. Check availability locally.')}
      </p>

      {!pkg.latestVersion && focus.source?.lane === 'newpkg' && focus.state !== 'closed' &&
        focus.state !== 'blocked' && (
          <div className="mt-5">
            <DiscoveryShelf placement="package" packageId={pkg.id} locale={locale} onNavigate={onNavigate} />
          </div>
        )}

      {/* Interactive Winget Parameter Capsules */}
      {pkg.latestVersion && !queryOnly ? (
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
                en: '⚡ Silent (--silent)',
                hidden: false
              },
              {
                active: optUserScope,
                toggle: () => setOptUserScope((v) => !v),
                zh: '👤 当前用户 (--scope user)',
                en: '👤 User Scope (--scope user)',
                hidden: false
              },
              {
                active: optCustomDir,
                toggle: () => setOptCustomDir((v) => !v),
                zh: '📁 自定义路径 (--location)',
                en: '📁 Custom Path (--location)',
                hidden: false
              },
              {
                active: optUpgrade && !isHistorical,
                toggle: () => setOptUpgrade((v) => !v),
                zh: '🔄 仅升级 (upgrade)',
                en: '🔄 Upgrade Only',
                hidden: isHistorical
              }
            ] as const
          )
            .filter((p) => !p.hidden)
            .map((pill) => (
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
            {activeManifest?.installerType ?? (pkg.latestVersion ? 'WinGet' : 'Pending')}
          </div>
        </div>

        <div className="rounded-2xl p-4" style={{ background: 'var(--s1)' }}>
          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '支持架构' : 'Architectures'}
          </div>
          <div className="mt-1 font-semibold mono text-[14px] truncate">
            {activeManifest?.architectures && activeManifest.architectures.length > 0
              ? activeManifest.architectures.join(' · ')
              : 'x64'}
          </div>
        </div>

        <div className="rounded-2xl p-4" style={{ background: 'var(--s1)' }}>
          <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '软件官网' : 'Homepage'}
          </div>
          {activeManifest?.homepage && cleanHost ? (
            <a
              href={activeManifest.homepage}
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
              SHA256 {isHistorical ? `(v${activeVersion})` : ''}
            </span>
            {!historicalLoading && activeManifest?.sampleSha256 ? (
              <CopyButton
                text={activeManifest.sampleSha256}
                label={locale === 'zh' ? '复制' : 'Copy'}
                locale={locale}
                className="text-[11px] font-medium text-[var(--brand)] hover:underline"
              />
            ) : null}
          </div>
          <div className="mt-1 font-semibold mono text-[13px] truncate" title={activeManifest?.sampleSha256 ?? ''}>
            {historicalLoading ? (locale === 'zh' ? '加载中…' : 'Loading…') : shaShort}
          </div>
        </div>
      </div>

      {/* Install Behavior, Trust Signals, CLI Commands & Dependencies Card */}
      {trustBadges.length > 0 ||
      allCommands.length > 0 ||
      (activeManifest?.packageDependencies?.length ?? 0) > 0 ? (
        <div className="mt-4 rounded-2xl p-4 sm:p-5 space-y-3.5" style={{ background: 'var(--s1)' }}>
          {trustBadges.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="font-semibold mr-0.5" style={{ color: 'var(--muted)' }}>
                {locale === 'zh' ? '安装画像：' : 'Install Profile:'}
              </span>
              {trustBadges.map((b) => (
                <span
                  key={b.key}
                  className={`px-2.5 py-1 rounded-lg font-medium ${
                    b.tone === 'ok'
                      ? 'tint-ok'
                      : b.tone === 'brand'
                        ? 'tint-brand'
                        : b.tone === 'warn'
                          ? 'tint-warn'
                          : ''
                  }`}
                  style={
                    b.tone === 'neutral'
                      ? { background: 'var(--s0)', color: 'var(--ink)' }
                      : undefined
                  }
                >
                  {b.label}
                </span>
              ))}
            </div>
          ) : null}

          {allCommands.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="font-semibold mr-1" style={{ color: 'var(--muted)' }}>
                {locale === 'zh' ? '提供终端命令：' : 'Provides CLI Commands:'}
              </span>
              {allCommands.map((cmd) => (
                <SpaLink
                  key={`cli-${cmd}`}
                  to={{ name: 'packages', command: cmd }}
                  locale={locale}
                  onNavigate={onNavigate}
                  title={
                    locale === 'zh'
                      ? `查看提供 ${cmd} 命令的全部软件包`
                      : `Browse packages providing "${cmd}"`
                  }
                  className="px-2.5 py-1 rounded-lg mono text-[11.5px] font-semibold tint-brand cursor-pointer hover:opacity-90"
                >
                  &gt;_ {cmd}
                </SpaLink>
              ))}
            </div>
          ) : null}

          {activeManifest?.packageDependencies && activeManifest.packageDependencies.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="font-semibold mr-1" style={{ color: 'var(--muted)' }}>
                {locale === 'zh' ? '依赖前置组件：' : 'Dependencies:'}
              </span>
              {activeManifest.packageDependencies.map((dep) => (
                <SpaLink
                  key={dep.packageId}
                  to={{ name: 'package', id: dep.packageId }}
                  locale={locale}
                  onNavigate={onNavigate}
                  className="px-2.5 py-1 rounded-lg mono text-[11.5px] cursor-pointer hover:underline"
                  style={{ background: 'var(--s0)', color: 'var(--brand)' }}
                >
                  🔗 {dep.packageId}
                  {dep.minimumVersion ? ` (≥${dep.minimumVersion})` : ''}
                </SpaLink>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Official Direct Installer Downloads & Multi-Arch SHA256 Table */}
      {(() => {
        const installerRows: ManifestInstallerItem[] =
          activeManifest?.installers && activeManifest.installers.length > 0
            ? activeManifest.installers
            : activeManifest?.sampleInstallerUrl
              ? [
                  {
                    architecture: activeManifest.architectures?.[0] ?? 'x64',
                    installerType: activeManifest.installerType,
                    scope: null,
                    installerLocale: null,
                    installerUrl: activeManifest.sampleInstallerUrl,
                    installerSha256: activeManifest.sampleSha256
                  }
                ]
              : [];

        if (installerRows.length === 0 && !historicalLoading) return null;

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
                {activeVersion ? (
                  <span className="mono text-[12.5px] ml-2 px-2 py-0.5 rounded-md tint-brand">
                    v{activeVersion}
                  </span>
                ) : null}
                <span className="text-[12px] font-normal ml-2" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh'
                    ? '链接与哈希来自 winget-pkgs 清单，请在下载后核对文件'
                    : 'URLs and hashes from winget-pkgs. Verify the downloaded file locally.'}
                </span>
              </h2>
              {activeManifest?.manifestPath ? (
                <a
                  href={`https://github.com/microsoft/winget-pkgs/tree/master/${activeManifest.manifestPath}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[12px] font-medium hover:underline"
                  style={{ color: 'var(--brand)' }}
                >
                  {locale === 'zh' ? '查看 YAML 源清单 ↗' : 'Manifest YAML ↗'}
                </a>
              ) : null}
            </div>

            <div
              className={`rounded-2xl overflow-hidden divide-y divide-[var(--line)] ${
                historicalLoading ? 'opacity-60 transition-opacity' : ''
              }`}
              style={{ background: 'var(--s1)' }}
            >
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
                          <span
                            className="hidden sm:inline mono text-[11px] ml-1.5"
                            style={{ color: 'var(--muted)' }}
                          >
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
                        onClick={() =>
                          trackEvent('download_installer', {
                            package_id: pkg.id,
                            arch: inst.architecture,
                            version: activeVersion ?? 'latest'
                          })
                        }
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
            {locale === 'zh' ? '相关提交与审核' : 'Related submissions'}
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

      {/* Inline Release Notes (if present in YAML manifest) */}
      {activeReleaseNotes ? (
        <div className="mt-8 rounded-2xl p-5 space-y-2.5" style={{ background: 'var(--s1)' }}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold">
              📝{' '}
              {locale === 'zh'
                ? `版本更新说明 ${activeVersion ? `(v${activeVersion})` : ''}`
                : `Release Notes ${activeVersion ? `(v${activeVersion})` : ''}`}
            </h2>
            {activeManifest?.releaseNotesUrl ? (
              <a
                href={activeManifest.releaseNotesUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[12px] font-medium hover:underline"
                style={{ color: 'var(--brand)' }}
              >
                {locale === 'zh' ? '官方完整更新日志 ↗' : 'Full Changelog ↗'}
              </a>
            ) : null}
          </div>
          <pre
            className={`text-[12.5px] whitespace-pre-wrap font-sans leading-relaxed ${
              !notesExpanded && activeReleaseNotes.length > 360 ? 'line-clamp-5' : ''
            }`}
            style={{ color: 'var(--ink)' }}
          >
            {activeReleaseNotes}
          </pre>
          {activeReleaseNotes.length > 360 ? (
            <button
              type="button"
              onClick={() => setNotesExpanded((v) => !v)}
              className="text-[12px] font-semibold cursor-pointer hover:underline"
              style={{ color: 'var(--brand)' }}
            >
              {notesExpanded
                ? locale === 'zh'
                  ? '收起更新说明 ▴'
                  : 'Show less ▴'
                : locale === 'zh'
                  ? '展开完整更新说明 ▾'
                  : 'Read full release notes ▾'}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Version Timeline */}
      <div className="mt-9 sm:mt-10">
        <div className="flex items-center justify-between gap-2 mb-4">
          <h2 className="text-[15px] font-semibold">
            {locale === 'zh' ? '版本时间线 ' : 'Version Timeline '}
            <span className="text-[12px] font-normal ml-1" style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '从提交到合并' : 'PR Submit → Merge Wait'}
            </span>
          </h2>
          {activeManifest?.releaseNotesUrl && !activeReleaseNotes ? (
            <a
              href={activeManifest.releaseNotesUrl}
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
                  ? `当前目录版本为 v${pkg.latestVersion}，可点击顶部版本按钮查看并切换历史版本。`
                  : `Currently published at v${pkg.latestVersion} on Microsoft CDN.`
                : locale === 'zh'
                  ? '该包为首次提交的新软件，合并后将在此记录历次版本过审耗时。'
                  : 'First-time package submission; version merge history will appear once published.'}
            </span>
            {activeManifest?.manifestPath ? (
              <a
                href={`https://github.com/microsoft/winget-pkgs/tree/master/${activeManifest.manifestPath}`}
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
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <span className="text-[13px] font-semibold">
                {locale === 'zh' ? 'README 实时版本徽章' : 'Live README Version Badge'}
              </span>
              <img
                src={pkgBadgePreviewSrc}
                alt={`winget ${pkg.id} badge`}
                height={20}
                className={`h-[20px] w-auto ${
                  badgeStyle === 'flat-square' ? 'rounded-none' : 'rounded-[3px]'
                }`}
              />
            </div>
            <div
              className="inline-flex items-center p-0.5 rounded-lg text-[11px]"
              style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
            >
              <button
                type="button"
                onClick={() => setBadgeStyle('flat')}
                className={`h-6 px-2 rounded-md cursor-pointer transition-colors ${
                  badgeStyle === 'flat'
                    ? 'bg-[var(--brand)] text-white font-semibold'
                    : 'hover:opacity-85'
                }`}
              >
                {locale === 'zh' ? '圆角 Flat' : 'Flat'}
              </button>
              <button
                type="button"
                onClick={() => setBadgeStyle('flat-square')}
                className={`h-6 px-2 rounded-md cursor-pointer transition-colors ${
                  badgeStyle === 'flat-square'
                    ? 'bg-[var(--brand)] text-white font-semibold'
                    : 'hover:opacity-85'
                }`}
              >
                {locale === 'zh' ? '直角 Flat-Square' : 'Flat-Square'}
              </button>
            </div>
          </div>
          <div
            className="mono text-[11.5px] px-3 py-2 rounded-xl truncate select-all"
            style={{ background: 'var(--s0)', color: 'var(--muted)' }}
          >
            {pkgBadgeMd}
          </div>
          <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? '嵌入 README 后，徽章随 WinGet 目录快照更新，点击可查看版本状态。'
              : 'The badge updates with the WinGet catalog snapshot and links to release status.'}
          </div>
        </div>

        <div className="flex sm:flex-col items-center sm:items-stretch gap-2 shrink-0">
          <CopyButton
            text={pkgBadgeMd}
            label={locale === 'zh' ? '复制 Markdown' : 'Copy Markdown'}
            locale={locale}
            analyticsEvent="copy_badge_code"
            analyticsParams={{
              scope: 'pkg',
              format: 'markdown',
              style: badgeStyle,
              target: pkg.id
            }}
            onCopied={() =>
              onToast(locale === 'zh' ? 'README 徽章 Markdown 已复制' : 'Badge Markdown copied')
            }
            className="h-8 px-3.5 rounded-lg text-[12px] font-semibold text-white bg-[var(--brand)]"
          />
          <CopyButton
            text={pkgBadgeHtml}
            label={locale === 'zh' ? '复制 HTML' : 'Copy HTML'}
            locale={locale}
            analyticsEvent="copy_badge_code"
            analyticsParams={{
              scope: 'pkg',
              format: 'html',
              style: badgeStyle,
              target: pkg.id
            }}
            onCopied={() =>
              onToast(locale === 'zh' ? '徽章 HTML 已复制' : 'Badge HTML copied')
            }
            className="h-8 px-3.5 rounded-lg text-[12px] font-semibold bg-[var(--s0)]"
          />
        </div>
      </div>

      {/* Maintainer CI/CD Automation Generator */}
      <MaintainerAutomationCard
        packageId={pkg.id}
        catalogVersion={pkg.latestVersion}
        targetVersion={shareTarget}
        prNumber={sharePr?.prNumber}
        locale={locale}
        onToast={onToast}
      />

      {/* Tags */}
      {pkg.tags.length > 0 ? (
        <div className="mt-6 flex flex-wrap items-center gap-1.5">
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
      {guidesForPackage(pkg.id).map(g => (
        <SpaLink key={g.slug} to={{ name: 'guides', slug: g.slug }} locale={locale} onNavigate={onNavigate}
          className="block tint-brand rounded-2xl px-5 py-4 font-semibold text-sm hover:underline">
          {locale === 'zh' ? '选包指南' : 'Guide'} · {g.title[locale]} →
        </SpaLink>
      ))}
      {relatedPackages.length > 0 ? (
        <div className="mt-10">
          <h2 className="mb-4 text-[15px] font-semibold">
            {locale === 'zh'
              ? `与 ${pkg.name} 相关的软件包`
              : `Packages related to ${pkg.name}`}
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
