import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Loader2, Plus, Terminal, X } from 'lucide-react';
import type { PackageDetailResponse } from '../../shared/types';
import { copy as dict, formatDuration, formatRelativeAgo, type Locale } from '../i18n';
import { GitHubLabelChip, InflightStatusPill } from './StatusPill';

interface Props {
  packageId: string | null;
  locale: Locale;
  selectedPack: Set<string>;
  onTogglePack: (id: string) => void;
  onCopy: (text: string, label?: string) => void;
  onDiagnosePr: (prNum: number) => void;
  onClose: () => void;
}

export function PackageDetailModal({
  packageId,
  locale,
  selectedPack,
  onTogglePack,
  onCopy,
  onDiagnosePr,
  onClose
}: Props) {
  const [detail, setDetail] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!packageId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/packages/${encodeURIComponent(packageId)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as PackageDetailResponse;
      })
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [packageId]);

  if (!packageId) return null;

  const t = dict[locale];
  const pkg = detail?.package;
  const manifest = detail?.manifest;
  const primaryPr = detail?.inflightPrs[0] ?? null;

  const steps =
    locale === 'zh'
      ? ['提交 PR', 'Azure 验证', '人工审核队列', '合并入库', 'CDN 可用']
      : ['PR Opened', 'Validation', 'Mod Queue', 'Merged', 'CDN Live'];

  let currentStepIdx = 0;
  if (primaryPr) {
    if (primaryPr.stage === 'validating' || primaryPr.stage === 'blocked') currentStepIdx = 1;
    else if (primaryPr.stage === 'moderator') currentStepIdx = 2;
    else if (primaryPr.stage === 'publishing') currentStepIdx = primaryPr.mergedAt ? 4 : 3;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={pkg?.name ?? packageId}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full max-w-3xl max-h-[88dvh] sm:max-h-[90vh] flex flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-2xl">
        {/* Mobile Sheet Grab Handle */}
        <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto mt-2.5 mb-0.5 shrink-0 sm:hidden" />

        {/* Fixed Sticky Header (Never scrolls out of view!) */}
        <div className="shrink-0 px-4 sm:px-6 pt-2.5 sm:pt-5 pb-3.5 border-b border-[var(--border)] flex items-start justify-between gap-3 bg-[var(--card)]">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h3 className="text-base sm:text-lg font-bold tracking-tight truncate max-w-full">
                {pkg?.name ?? packageId}
              </h3>
              <span className="font-mono text-xs px-2 py-0.5 rounded border tint-muted break-all">
                {pkg?.id ?? packageId}
              </span>
              {pkg?.moniker && (
                <span className="font-mono text-xs px-2 py-0.5 rounded border tint-primary whitespace-nowrap">
                  #{pkg.moniker}
                </span>
              )}
            </div>
            {pkg && (
              <p className="text-xs text-[var(--muted)] line-clamp-2">
                {manifest?.shortDescription ??
                  (locale === 'zh'
                    ? `由 ${pkg.publisher} 提交/发布的 Windows 软件包`
                    : `Package by ${pkg.publisher}`)}
              </p>
            )}
          </div>

          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--fg)] shrink-0 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Independent Scrollable Sheet Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 sm:py-5 space-y-5 pb-safe">
          {loading && !detail ? (
            <div className="py-14 flex flex-col items-center justify-center gap-3 text-xs text-[var(--muted)]">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--primary)]" />
              <span>
                {locale === 'zh'
                  ? '正在聚合 CDN 索引库、实时 PR 队列与官方 YAML 清单...'
                  : 'Loading CDN package index, live PR pipeline & YAML manifest...'}
              </span>
            </div>
          ) : error || !pkg ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-[var(--error)]">{error ?? 'Not found'}</p>
            </div>
          ) : (
            <>
              {manifest?.homepage && (
                <div className="flex flex-wrap items-center gap-3 -mt-1 text-xs">
                  <a
                    href={manifest.homepage}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline"
                  >
                    <span>{locale === 'zh' ? '软件官网' : 'Homepage'}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  {manifest.releaseNotesUrl && (
                    <a
                      href={manifest.releaseNotesUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline"
                    >
                      <span>Release Notes</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}

              {/* Section 1: Published Catalog Metadata */}
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                  {t.detailPublishedHeader}
                </div>

                {pkg.latestVersion ? (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <div className="flex-1 rounded-xl bg-[var(--subtle)] border border-[var(--border)] px-3.5 py-2.5 font-mono text-xs flex items-center justify-between gap-2 min-w-0">
                      <span className="truncate text-[var(--code-fg)]">
                        winget install -e --id {pkg.id}
                      </span>
                      <button
                        onClick={() => onCopy(`winget install -e --id ${pkg.id}`)}
                        className="inline-flex items-center gap-1 text-[var(--primary)] font-sans font-medium whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>{locale === 'zh' ? '复制' : 'Copy'}</span>
                      </button>
                    </div>

                    <button
                      onClick={() => onTogglePack(pkg.id)}
                      className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                        selectedPack.has(pkg.id)
                          ? 'tint-primary'
                          : 'border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)]'
                      }`}
                    >
                      {selectedPack.has(pkg.id) ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>{t.inPack}</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-3.5 h-3.5" />
                          <span>{t.addPack}</span>
                        </>
                      )}
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl border tint-warning px-3.5 py-2.5 text-xs leading-relaxed">
                    {locale === 'zh'
                      ? '官方 source2.msix 索引库暂未收录此软件，当前正处于首次提交 (New-Package) 人工审核队列中。'
                      : 'Not yet indexed in official source2.msix; currently awaiting New-Package moderation.'}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                  <div className="p-2.5 rounded-xl bg-[var(--subtle)] border border-[var(--border)]">
                    <div className="text-[var(--muted)]">
                      {locale === 'zh' ? '线上最新版本' : 'Published Version'}
                    </div>
                    <div className="font-mono font-semibold mt-0.5">
                      {pkg.latestVersion ? `v${pkg.latestVersion}` : t.unlistedBadge}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[var(--subtle)] border border-[var(--border)]">
                    <div className="text-[var(--muted)]">
                      {locale === 'zh' ? '安装器类型' : 'Installer Type'}
                    </div>
                    <div className="font-mono font-semibold mt-0.5 truncate">
                      {manifest?.installerType ?? (pkg.latestVersion ? 'Standard' : 'Pending PR')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[var(--subtle)] border border-[var(--border)]">
                    <div className="text-[var(--muted)]">
                      {locale === 'zh' ? '支持架构' : 'Architectures'}
                    </div>
                    <div className="font-mono font-semibold mt-0.5 truncate">
                      {manifest?.architectures.length ? manifest.architectures.join(', ') : 'x64'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[var(--subtle)] border border-[var(--border)]">
                    <div className="text-[var(--muted)]">
                      {manifest?.license
                        ? locale === 'zh'
                          ? '许可协议'
                          : 'License'
                        : locale === 'zh'
                          ? '发布者 / 提交方'
                          : 'Publisher'}
                    </div>
                    <div
                      className="font-semibold mt-0.5 truncate"
                      title={manifest?.license ?? pkg.publisher}
                    >
                      {manifest?.license ?? pkg.publisher}
                    </div>
                  </div>
                </div>

                {manifest?.sampleSha256 && (
                  <div className="rounded-xl bg-[var(--subtle)] border border-[var(--border)] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[var(--muted)] truncate">
                      SHA256: {manifest.sampleSha256.slice(0, 24)}...
                    </span>
                    {manifest.sampleInstallerUrl && (
                      <a
                        href={manifest.sampleInstallerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline whitespace-nowrap shrink-0"
                      >
                        <span>{locale === 'zh' ? '直链下载安装器' : 'Installer URL'}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                )}
              </div>

              {/* Section 2: In-Flight PR Pipeline */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                  {t.detailInflightHeader}
                </div>

                {primaryPr ? (
                  <div className="rounded-xl bg-[var(--subtle)] border border-[var(--border)] p-3.5 sm:p-4 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-semibold text-sm font-mono">
                          {primaryPr.targetVersion
                            ? `v${primaryPr.targetVersion}`
                            : primaryPr.title}
                        </span>
                        <a
                          href={primaryPr.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-xs text-[var(--primary)] hover:underline whitespace-nowrap"
                        >
                          <span>#{primaryPr.prNumber}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <span className="text-xs text-[var(--muted)] whitespace-nowrap">
                          @{primaryPr.author} · {formatRelativeAgo(primaryPr.createdAt, locale)}
                        </span>
                      </div>
                      <InflightStatusPill pr={primaryPr} locale={locale} />
                    </div>

                    {/* 5-Step Pipeline Stepper */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                      {steps.map((stepLabel, idx) => {
                        let cls = 'tint-muted opacity-65';
                        let badge = `${idx + 1}.`;
                        if (idx < currentStepIdx) {
                          cls = 'tint-success';
                          badge = '✓';
                        } else if (idx === currentStepIdx) {
                          cls =
                            primaryPr.stage === 'blocked'
                              ? 'tint-error font-semibold'
                              : 'tint-primary font-semibold';
                          badge = primaryPr.stage === 'blocked' ? '!' : '●';
                        }
                        return (
                          <div
                            key={stepLabel}
                            className={`px-2.5 py-2 rounded-lg border ${cls} flex items-center gap-1.5`}
                          >
                            <span className="font-mono shrink-0">{badge}</span>
                            <span className="truncate">{stepLabel}</span>
                          </div>
                        );
                      })}
                    </div>

                    {primaryPr.blockingReason && (
                      <div className="rounded-lg border tint-error px-3 py-2 text-xs">
                        {primaryPr.blockingReason}
                      </div>
                    )}

                    {primaryPr.labels.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {primaryPr.labels.map((lb) => (
                          <GitHubLabelChip key={lb} label={lb} />
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)] text-xs">
                      <span className="text-[var(--muted)] whitespace-nowrap">
                        {locale === 'zh' ? '预计剩余等待: ' : 'Est. remaining: '}
                        <strong className="text-[var(--fg)] font-mono">
                          {formatDuration(primaryPr.estimatedWaitMinutes, locale)}
                        </strong>
                      </span>
                      <button
                        onClick={() => {
                          onClose();
                          onDiagnosePr(primaryPr.prNumber);
                        }}
                        className="text-[var(--primary)] font-medium hover:underline cursor-pointer"
                      >
                        {locale === 'zh' ? '打开 PR 算号详情 →' : 'Open in PR Estimator →'}
                      </button>
                    </div>

                    {/* Geek Local PR Manifest Test Command */}
                    <div className="rounded-lg bg-[var(--card)] border border-[var(--border)] p-3 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-3">
                        <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                          <Terminal className="w-3.5 h-3.5 text-[var(--primary)] shrink-0" />
                          <span className="truncate">
                            {locale === 'zh'
                              ? '本地直接拉取测试此未合并 PR'
                              : 'Test unmerged PR manifest locally'}
                          </span>
                        </span>
                        <button
                          onClick={() =>
                            onCopy(
                              `gh pr checkout ${primaryPr.prNumber} -R microsoft/winget-pkgs && winget install --manifest ./manifests/${pkg.id.charAt(0).toLowerCase()}/${pkg.id.split('.').join('/')}${primaryPr.targetVersion ? '/' + primaryPr.targetVersion : ''}`
                            )
                          }
                          className="text-[var(--primary)] font-medium hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {locale === 'zh' ? '复制命令' : 'Copy'}
                        </button>
                      </div>
                      <div className="font-mono text-[var(--muted)] truncate">
                        gh pr checkout {primaryPr.prNumber} -R microsoft/winget-pkgs &amp;&amp;
                        winget install -m ./manifests/...
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl bg-[var(--subtle)] border border-[var(--border)] px-4 py-3 flex items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--muted)]">
                      {locale === 'zh'
                        ? '当前队列中暂无该软件的未合并 PR，线上版本即为最新。'
                        : 'No open pull requests for this package.'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full border tint-success whitespace-nowrap shrink-0">
                      {t.noInflightBadge}
                    </span>
                  </div>
                )}
              </div>

              {/* Recent Merged History */}
              {detail && detail.recentMergedPrs.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                    {locale === 'zh' ? '近期已合并 PR 记录' : 'Recently Merged PRs'}
                  </div>
                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden text-xs">
                    {detail.recentMergedPrs.slice(0, 4).map((m) => (
                      <div
                        key={m.prNumber}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-[var(--card)]"
                      >
                        <div className="min-w-0 truncate">
                          <a
                            href={m.htmlUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-[var(--primary)] hover:underline mr-2"
                          >
                            #{m.prNumber}
                          </a>
                          <span className="font-medium">{m.targetVersion ?? m.title}</span>
                          <span className="text-[var(--muted)] ml-2">@{m.author}</span>
                        </div>
                        <span className="font-mono text-[var(--muted)] whitespace-nowrap shrink-0">
                          {formatDuration(m.waitMinutes, locale)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
