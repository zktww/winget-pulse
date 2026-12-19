import { DiscoveryShelf } from '../components/DiscoveryShelf';
import { referenceText } from '../../shared/newPackageEta';
import { NewPackageReference } from '../components/NewPackageReference';
import { RankTrend } from '../components/RankTrend';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InflightPrItem, PrEstimatorResponse } from '../../shared/types';
import { validPackId } from '../../shared/packIds';
import { formatEtaRange, formatRelativeAgo, type Locale } from '../i18n';
import { CopyButton } from '../components/CopyButton';
import { MaintainerAutomationCard } from '../components/MaintainerAutomationCard';
import { SpaLink } from '../components/SpaLink';
import { GitHubLabelChip } from '../components/StatusPill';
import type { RouteState } from '../lib/router';

interface PrDetailViewProps {
  prNumber: number;
  refreshKey: number;
  locale: Locale;
  isWatched: boolean;
  onToggleWatch: (diag: PrEstimatorResponse) => void;
  onSyncWatchedPr?: (pr: InflightPrItem) => void;
  onNavigate: (route: RouteState) => void;
  onToast: (msg: string) => void;
}

function downloadPrSharePng(diag: PrEstimatorResponse, locale: Locale): void {
  const pr = diag.pr;
  const reference = diag.newPackageEta && referenceText(diag.newPackageEta, locale);
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const grad = ctx.createLinearGradient(0, 0, 1200, 630);
  grad.addColorStop(0, '#051026');
  grad.addColorStop(1, '#0C1E44');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1200, 630);

  // Subtle signature pulse wave
  ctx.strokeStyle = 'rgba(49, 142, 253, 0.45)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, 545);
  ctx.bezierCurveTo(280, 510, 480, 565, 760, 520);
  ctx.bezierCurveTo(960, 488, 1080, 510, 1200, 485);
  ctx.stroke();

  // Brand header
  ctx.fillStyle = '#318EFD';
  ctx.font = '700 28px Inter, -apple-system, sans-serif';
  ctx.fillText(
    locale === 'zh' ? 'WinGet Pulse · PR 实时进度' : 'WinGet Pulse · Live PR Status',
    80,
    96
  );

  // PR & Author
  ctx.fillStyle = '#5AA6FF';
  ctx.font = '600 26px "JetBrains Mono", monospace';
  ctx.fillText(`#${pr.prNumber}  ·  @${pr.author}`, 80, 185);

  // Package ID + Version
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 50px Inter, -apple-system, sans-serif';
  const titleText = `${pr.packageId} ${pr.targetVersion ?? ''}`.trim().slice(0, 38);
  ctx.fillText(titleText, 80, 260);

  // Progress bar
  ctx.fillStyle = '#12224A';
  ctx.beginPath();
  ctx.roundRect(80, 320, 1040, 22, 11);
  ctx.fill();

  const pct = pr.mergedAt
    ? 1
    : pr.stage === 'publishing'
      ? 0.88
      : pr.queueRank && pr.laneTotal
        ? Math.min(0.92, Math.max(0.1, (pr.laneTotal - pr.queueRank + 1) / pr.laneTotal))
        : 0.25;
  const barGrad = ctx.createLinearGradient(80, 0, 1120, 0);
  barGrad.addColorStop(0, '#155CE8');
  barGrad.addColorStop(1, '#318EFD');
  ctx.fillStyle = barGrad;
  ctx.beginPath();
  ctx.roundRect(80, 320, Math.round(1040 * pct), 22, 11);
  ctx.fill();

  // Stats
  ctx.fillStyle = '#8DA0BF';
  ctx.font = '500 22px Inter, -apple-system, sans-serif';
  ctx.fillText(locale === 'zh' ? '当前通道排名' : 'Lane Queue Rank', 80, 415);
  ctx.fillText(reference?.label ?? (locale === 'zh' ? '预计上线窗口' : 'Estimated Arrival'), 620, 415);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 46px "JetBrains Mono", monospace';
  const rankStr =
    pr.queueRank && pr.laneTotal
      ? `#${pr.queueRank.toLocaleString('en-US')} / ${pr.laneTotal.toLocaleString('en-US')}`
      : pr.mergedAt
        ? 'Merged'
        : pr.stage;
  ctx.fillText(rankStr, 80, 474);

  ctx.fillStyle = '#22C58B';
  ctx.fillText(reference?.value ?? formatEtaRange(pr, locale).full, 620, 474, 500);

  ctx.fillStyle = '#64748B';
  ctx.font = '500 21px "JetBrains Mono", monospace';
  ctx.fillText(`winget.zktww.cn/pr/${pr.prNumber}`, 80, 580);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `winget-pr-${pr.prNumber}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, 'image/png');
}

export function PrDetailView({
  prNumber,
  refreshKey,
  locale,
  isWatched,
  onToggleWatch,
  onSyncWatchedPr,
  onNavigate,
  onToast
}: PrDetailViewProps) {
  const [data, setData] = useState<PrEstimatorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const lastRefresh = useRef(refreshKey);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [jumpInput, setJumpInput] = useState('');
  const [badgeScope, setBadgeScope] = useState<'pkg' | 'pr'>('pkg');
  const [badgeStyle, setBadgeStyle] = useState<'flat' | 'flat-square'>('flat');
  const syncWatchedRef = useRef(onSyncWatchedPr);
  syncWatchedRef.current = onSyncWatchedPr;

  const triggerRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setLoadError(false);

    (async () => {
      try {
        let res = await fetch(`/api/prs/${prNumber}`);
        if (!res.ok && res.status !== 404) {
          await new Promise((r) => window.setTimeout(r, 350));
          if (cancelled) return;
          res = await fetch(`/api/prs/${prNumber}`);
        }
        if (res.status === 404) {
          if (!cancelled) {
            setNotFound(true);
            setData(null);
          }
          return;
        }
        if (!res.ok) throw new Error('PR lookup failed');
        const json = (await res.json()) as PrEstimatorResponse;
        if (!cancelled) {
          setData(json);
          setLoadError(false);
          syncWatchedRef.current?.(json.pr);
          document.title = `#${json.pr.prNumber} ${json.pr.packageId} — WinGet Pulse`;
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
  }, [prNumber, reloadNonce]);

  // Keep the initial status and rank on screen while a cold worker loads the archive.
  useEffect(() => {
    if (data?.pr.prNumber !== prNumber || !data.newPackageEta || loading) return;
    const poll = lastRefresh.current !== refreshKey;
    if (!poll && !data.etaPending) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      lastRefresh.current = refreshKey;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const result = await fetch(`/api/prs/${prNumber}${poll ? '' : '?eta=refresh'}`, { signal });
        if (!result.ok) throw new Error('PR refresh failed');
        const next = await result.json() as PrEstimatorResponse;
        if (controller.signal.aborted) return;
        if (next.pr.prNumber !== prNumber) throw new Error('Unexpected PR');
        setData(poll ? next : { ...next, etaPending: false });
        syncWatchedRef.current?.(next.pr);
      } catch {
        // End the single archive retry even on timeout. The original response
        // still carries a labelled fallback sample or an unavailable reason.
        if (!controller.signal.aborted && data.etaPending) setData({ ...data, etaPending: false });
      }
    }, poll ? 0 : 1800);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [data, prNumber, loading, refreshKey]);

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(jumpInput.replace(/[^0-9]/g, ''));
    if (Number.isInteger(num) && num > 0) {
      setJumpInput('');
      onNavigate({ name: 'pr', num });
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-6">
        <div className="h-5 w-28 rounded skeleton" />
        <div className="h-9 w-80 rounded-lg skeleton" />
        <div className="grid grid-cols-5 gap-2 pt-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-14 rounded-xl skeleton" />
          ))}
        </div>
        <div className="grid md:grid-cols-2 gap-4">
          <div className="h-44 rounded-3xl skeleton" />
          <div className="h-44 rounded-3xl skeleton" />
        </div>
        <div className="h-20 rounded-2xl skeleton" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-5 py-14 text-center space-y-5">
        <h1 className="text-[22px] font-bold">
          {locale === 'zh'
            ? `加载 PR #${prNumber} 暂时超时`
            : `Temporarily failed to load PR #${prNumber}`}
        </h1>
        <p className="text-[14px]" style={{ color: 'var(--muted)' }}>
          {locale === 'zh'
            ? '网络波动或 GitHub 上游响应较慢，点击重试即可恢复。'
            : 'Upstream GitHub request timed out. Please retry.'}
        </p>
        <div className="flex justify-center gap-3">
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
            onClick={() => onNavigate({ name: 'queue' })}
            className="h-10 px-5 rounded-xl text-[13px] font-semibold cursor-pointer"
            style={{ background: 'var(--s1)' }}
          >
            {locale === 'zh' ? '返回队列雷达' : 'Queue Radar'}
          </button>
        </div>
      </div>
    );
  }

  if (notFound || !data) {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-5 py-14 text-center space-y-5">
        <h1 className="text-[24px] font-bold">
          {locale === 'zh' ? `未找到 PR #${prNumber}` : `PR #${prNumber} Not Found`}
        </h1>
        <p className="text-[14px]" style={{ color: 'var(--muted)' }}>
          {locale === 'zh'
            ? '请确认该编号为 microsoft/winget-pkgs 仓库的有效 Pull Request 编号。'
            : 'Please verify that this number corresponds to a Pull Request in microsoft/winget-pkgs.'}
        </p>
        <form onSubmit={handleJump} className="flex max-w-sm mx-auto gap-2">
          <input
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder={locale === 'zh' ? '输入其他 PR 编号，如 482214…' : 'Try e.g. 482214…'}
            className="flex-1 h-10 px-3.5 rounded-xl text-[14px] mono outline-none"
            style={{ background: 'var(--s1)', border: '1px solid var(--line)' }}
          />
          <button
            type="submit"
            className="h-10 px-4 rounded-xl text-[13px] font-semibold text-white cursor-pointer"
            style={{ background: 'var(--brand)' }}
          >
            {locale === 'zh' ? '查询' : 'Check'}
          </button>
        </form>
      </div>
    );
  }

  const { pr, aheadInLane, passedInLane, fixCommand, localTestCommand } = data;
  const eta = formatEtaRange(pr, locale);
  const reference = data.newPackageEta && referenceText(data.newPackageEta, locale, data.etaPending);
  const isSynced = pr.publication === 'published';
  const isMerged = Boolean(pr.mergedAt);

  // Compute 5-step stepper index (1..5)
  let activeStep = 3;
  if (isSynced) activeStep = 6; // all 5 completed
  else if (isMerged) activeStep = 5;
  else if (pr.stage === 'publishing') activeStep = 4;
  else if (pr.stage === 'moderator') activeStep = 3;
  else if (pr.stage === 'validating' || pr.stage === 'blocked') activeStep = 2;

  const steps =
    locale === 'zh'
      ? ['提交', '自动验证', '人工审核', '合并', '目录收录']
      : ['Opened', 'CI Check', 'Moderator', 'Merged', 'In catalog'];

  const progressPct = isMerged
    ? 100
    : pr.stage === 'publishing'
      ? 90
      : pr.queueRank && pr.laneTotal
        ? Math.min(96, Math.max(6, Math.round(((passedInLane + 1) / pr.laneTotal) * 100)))
        : pr.stage === 'validating'
          ? 20
          : 12;

  const shareUrl = `${window.location.origin}/pr/${pr.prNumber}`;
  const canonicalOrigin = 'https://winget.zktww.cn';
  const hasValidPkgId = validPackId(pr.packageId);
  const effectiveBadgeScope = hasValidPkgId ? badgeScope : 'pr';
  const encPkgId = encodeURIComponent(pr.packageId);
  const badgeStyleQs = badgeStyle === 'flat-square' ? '?style=flat-square' : '';

  const activeBadgePreviewSrc =
    effectiveBadgeScope === 'pkg'
      ? `/badge/pkg/${encPkgId}.svg${badgeStyleQs}`
      : `/badge/pr/${pr.prNumber}.svg${badgeStyleQs}`;
  const badgeMd =
    effectiveBadgeScope === 'pkg'
      ? `[![WinGet](${canonicalOrigin}/badge/pkg/${encPkgId}.svg${badgeStyleQs})](${canonicalOrigin}/p/${encPkgId}?ref=readme)`
      : `[![WinGet](${canonicalOrigin}/badge/pr/${pr.prNumber}.svg${badgeStyleQs})](${canonicalOrigin}/pr/${pr.prNumber}?ref=readme)`;
  const badgeHtml =
    effectiveBadgeScope === 'pkg'
      ? `<a href="${canonicalOrigin}/p/${encPkgId}?ref=readme"><img src="${canonicalOrigin}/badge/pkg/${encPkgId}.svg${badgeStyleQs}" alt="WinGet ${pr.packageId}" height="20" /></a>`
      : `<a href="${canonicalOrigin}/pr/${pr.prNumber}?ref=readme"><img src="${canonicalOrigin}/badge/pr/${pr.prNumber}.svg${badgeStyleQs}" alt="WinGet PR #${pr.prNumber}" height="20" /></a>`;

  const confidenceLabel =
    pr.etaConfidence === 'high'
      ? { text: locale === 'zh' ? '高' : 'High', cls: 'tint-ok' }
      : pr.etaConfidence === 'low'
        ? { text: locale === 'zh' ? '暂停' : 'Paused', cls: 'tint-err' }
        : { text: locale === 'zh' ? '中' : 'Medium', cls: 'tint-warn' };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      {/* Top Breadcrumb + Quick PR Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 text-[12px]">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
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
            to={{ name: 'queue' }}
            locale={locale}
            onNavigate={onNavigate}
            className="cursor-pointer hover:underline"
          >
            {locale === 'zh' ? '队列雷达' : 'Queue Radar'}
          </SpaLink>
          <span>/</span>
          <span className="mono">#{pr.prNumber}</span>
        </nav>

        <form onSubmit={handleJump} className="flex items-center gap-1.5">
          <input
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder={locale === 'zh' ? '查其他 #PR 号…' : 'Jump to #PR…'}
            className="w-32 sm:w-36 h-7 px-2.5 rounded-lg text-[12px] mono outline-none"
            style={{ background: 'var(--s1)', border: '1px solid var(--line)' }}
          />
          <button
            type="submit"
            className="h-7 px-2.5 rounded-lg text-[12px] font-medium cursor-pointer"
            style={{ background: 'var(--s1)', color: 'var(--brand)' }}
          >
            GO
          </button>
        </form>
      </div>

      {/* PR Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3 text-[13px]">
            <a
              href={pr.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="mono font-semibold hover:underline"
              style={{ color: 'var(--brand)' }}
            >
              #{pr.prNumber} ↗
            </a>
            {pr.packageId !== 'Unknown.PRTitle' ? (
              <SpaLink
                to={{ name: 'package', id: pr.packageId, target: pr.targetVersion ?? undefined, pr: pr.prNumber }}
                locale={locale}
                onNavigate={onNavigate}
                className="text-[12px] hover:underline cursor-pointer"
                style={{ color: 'var(--muted)' }}
              >
                {locale === 'zh' ? '查看软件页 →' : 'Package page →'}
              </SpaLink>
            ) : null}
          </div>

          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.02em] mt-1 break-all">
            {hasValidPkgId ? pr.packageId : pr.title}{' '}
            {hasValidPkgId && pr.targetVersion ? (
              <span className="mono font-medium inline-block max-w-full" style={{ color: 'var(--muted)' }}>
                {pr.targetVersion}
              </span>
            ) : null}
          </h1>

          <div className="text-[13px] mt-1 flex flex-wrap items-center gap-x-2 gap-y-1" style={{ color: 'var(--muted)' }}>
            <span>
              {pr.lane === 'newpkg'
                ? locale === 'zh'
                  ? 'New package (新软件首次收录)'
                  : 'New package'
                : locale === 'zh'
                  ? 'Version update (版本更新)'
                  : 'Version update'}
            </span>
            <span>·</span>
            <SpaLink
              to={{ name: 'author', handle: pr.author }}
              locale={locale}
              onNavigate={onNavigate}
              className="font-medium hover:underline cursor-pointer"
              style={{ color: 'var(--brand)' }}
            >
              @{pr.author}
            </SpaLink>
            <span>·</span>
            <span>
              {formatRelativeAgo(pr.createdAt, locale)}
              {locale === 'zh' ? '提交' : ' opened'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onToggleWatch(data)}
            className="h-9 px-4 rounded-xl text-[13px] font-semibold cursor-pointer transition-colors"
            style={{
              background: isWatched ? 'var(--s2)' : 'var(--brand)',
              color: isWatched ? 'var(--brand)' : '#FFFFFF'
            }}
          >
            {isWatched
              ? locale === 'zh'
                ? '✓ 已跟踪'
                : '✓ Following'
              : locale === 'zh'
                ? '+ 跟踪 PR'
                : '+ Follow PR'}
          </button>

          <CopyButton
            text={shareUrl}
            label={locale === 'zh' ? '分享链接' : 'Share'}
            locale={locale}
            onCopied={() =>
              onToast(locale === 'zh' ? 'PR 进度页链接已复制' : 'PR link copied')
            }
            className="h-9 px-4 rounded-xl text-[13px] font-semibold bg-[var(--s1)] hover:bg-[var(--s2)]"
          />
        </div>
      </div>

      {/* 5-Step Pipeline Stepper with Connecting Track Lines */}
      <div className="mt-8 grid grid-cols-5 gap-0 text-center text-[11px] sm:text-[12px]">
        {steps.map((label, i) => {
          const stepNum = i + 1;
          const isBlockedHere = pr.stage === 'blocked' && stepNum === 2;
          const isDone = stepNum < activeStep && !isBlockedHere;
          const isCurrent = stepNum === activeStep && !isBlockedHere;

          // Segment line connecting previous circle center (i - 1) -> this circle center (i)
          let lineBg = 'var(--line)';
          if (i > 0) {
            if (isBlockedHere) {
              lineBg = 'linear-gradient(90deg, var(--ok), var(--err))';
            } else if (stepNum < activeStep) {
              lineBg = 'var(--ok)';
            } else if (stepNum === activeStep) {
              lineBg = 'linear-gradient(90deg, var(--ok), var(--brand))';
            }
          }

          return (
            <div key={label} className="relative px-1">
              {i > 0 ? (
                <div
                  aria-hidden="true"
                  className="absolute top-4 right-1/2 w-full h-[2.5px] -translate-y-1/2 z-0 transition-all"
                  style={{ background: lineBg }}
                />
              ) : null}

              <div
                className="relative z-10 mx-auto w-8 h-8 rounded-full grid place-items-center font-semibold"
                style={{
                  background: isBlockedHere
                    ? 'var(--err)'
                    : isDone
                      ? 'var(--ok)'
                      : isCurrent
                        ? 'var(--brand)'
                        : 'var(--s2)',
                  color: isBlockedHere || isDone || isCurrent ? '#FFFFFF' : 'var(--muted)',
                  boxShadow: isCurrent
                    ? '0 0 0 4px var(--s0), 0 0 0 8px color-mix(in srgb, var(--brand) 24%, transparent)'
                    : '0 0 0 4px var(--s0)'
                }}
              >
                {isBlockedHere ? '!' : isDone ? '✓' : isCurrent ? '●' : stepNum}
              </div>
              <div
                className={`mt-2.5 truncate ${isCurrent || isBlockedHere ? 'font-semibold' : ''}`}
                style={{
                  color: isBlockedHere
                    ? 'var(--err)'
                    : isCurrent
                      ? 'var(--brand)'
                      : isDone
                        ? 'var(--ink)'
                        : 'var(--muted)'
                }}
              >
                {label}
              </div>
            </div>
          );
        })}
      </div>

      {/* 2 Hero Rank & ETA Cards */}
      <div className="mt-8 grid md:grid-cols-2 gap-4">
        <div className="rounded-3xl p-6" style={{ background: 'var(--s1)' }}>
          <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
            {pr.lane === 'newpkg'
              ? locale === 'zh'
                ? '新包通道排名'
                : 'New-Package Lane Rank'
              : locale === 'zh'
                ? '更新快车道排名 (FIFO)'
                : 'Update Fast-Lane Rank'}
            {pr.queueRank != null && <span className="ml-2 tint-brand px-2 rounded-full">
              {pr.rankSource === 'estimated' ? (locale === 'zh' ? '估算' : 'Estimated') : (locale === 'zh' ? '按提交时间计数' : 'By submission time')}
            </span>}
          </div>

          <div className="mt-1 text-[34px] sm:text-[40px] font-bold mono num leading-tight">
            {pr.queueRank ? (
              <>
                {pr.rankSource === 'estimated' ? '≈' : ''}{pr.queueRank.toLocaleString('en-US')}{' '}
                <span className="text-[16px] font-medium" style={{ color: 'var(--muted)' }}>
                  / {pr.laneTotal.toLocaleString('en-US')}
                </span>
              </>
            ) : isMerged ? (
              <span style={{ color: 'var(--ok)' }}>
                {locale === 'zh' ? '已合并' : 'Merged'}
              </span>
            ) : pr.publication === 'closed' ? (
              <span>{locale === 'zh' ? '已关闭' : 'Closed'}</span>
            ) : pr.stage === 'moderator' || pr.stage === 'publishing' ? (
              <span>{pr.stage === 'moderator' ? (locale === 'zh' ? '位次待确认' : 'Rank pending') : (locale === 'zh' ? '审核通过' : 'Approved')}</span>
            ) : pr.stage === 'validating' ? (
              <span>{locale === 'zh' ? '自动验证中' : 'Validating'}</span>
            ) : (
              <span style={{ color: 'var(--err)' }}>
                {locale === 'zh' ? '暂停排队' : 'Paused'}
              </span>
            )}
          </div>

          <div
            className="mt-3.5 h-2.5 rounded-full overflow-hidden"
            style={{ background: 'var(--s2)' }}
          >
            <div
              className="h-2.5 rounded-full transition-all"
              style={{
                width: `${progressPct}%`,
                background:
                  pr.stage === 'blocked'
                    ? 'var(--err)'
                    : 'linear-gradient(90deg, #155CE8, #318EFD)'
              }}
            />
          </div>

          <div className="mt-2.5 text-[12px]" style={{ color: 'var(--muted)' }}>
            {pr.queueRank ? (
              locale === 'zh' ? (
                `前方 ${aheadInLane.toLocaleString('en-US')} 个 · 后提交 ${passedInLane.toLocaleString('en-US')} 个`
              ) : (
                `${aheadInLane.toLocaleString('en-US')} ahead · ${passedInLane.toLocaleString('en-US')} submitted later`
              )
            ) : isMerged ? (
              locale === 'zh' ? (
                '代码已合入 master 分支'
              ) : (
                'Merged into microsoft/winget-pkgs master'
              )
            ) : (
              locale === 'zh' ? (
                `当前同阶段共 ${pr.laneTotal.toLocaleString('en-US')} 个 PR`
              ) : (
                `${pr.laneTotal.toLocaleString('en-US')} PRs in this stage`
              )
            )}
          </div>
          {data.newPackageEta && pr.checkedAt && <div className="mt-2 text-xs text-[var(--muted)]">
            {pr.stale ? (locale === 'zh' ? '历史快照' : 'Cached') : (locale === 'zh' ? '查询时间' : 'Checked')}
            {' · '}<time dateTime={pr.checkedAt}>{formatRelativeAgo(pr.checkedAt, locale)}</time>
          </div>}
        </div>

        {data.newPackageEta ? (
          <NewPackageReference eta={data.newPackageEta} pending={data.etaPending} locale={locale} onRetry={triggerRetry} />
        ) : (
          <div className="rounded-3xl p-6" style={{ background: 'var(--s1)' }}>
            <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
              {pr.publication ? (locale === 'zh' ? '发布状态' : 'Publication') : (locale === 'zh' ? '预计剩余时间' : 'Estimated time remaining')}
            </div>

            <div className="mt-1 text-[34px] sm:text-[40px] font-bold mono num leading-tight">
              {eta.value}{' '}
              {eta.unit ? <span className="text-[16px] font-medium font-sans">{eta.unit}</span> : null}
            </div>

            <div className="mt-3 text-[12px] space-y-1" style={{ color: 'var(--muted)' }}>
              {pr.etaMinMinutes != null && !pr.publication && <div>
                {locale === 'zh' ? '估算可信度 ' : 'Confidence '}
                <span className={confidenceLabel.cls}>{confidenceLabel.text}</span>
              </div>}
              {pr.checkedAt && <div>{pr.stale ? (locale === 'zh' ? '历史快照' : 'Cached') : (locale === 'zh' ? '查询时间' : 'Checked')} · {formatRelativeAgo(pr.checkedAt, locale)}</div>}
            </div>
          </div>
        )}
      </div>
      {data.newPackageEta && !data.etaPending && <RankTrend key={pr.prNumber} points={data.newPackageEta.rankHistory} locale={locale} />}

      {/* Actionable Guidance Banner */}
      {pr.publication && !isSynced ? (
        <div className="mt-4 rounded-2xl p-5 tint-brand">
          <b>{eta.full}</b>
          {pr.publishedVersion && <span> · {locale === 'zh' ? '当前版本' : 'Current'} v{pr.publishedVersion}</span>}
        </div>
      ) : pr.stage === 'blocked' ? (
        <div className="mt-4 rounded-2xl p-5 space-y-3 tint-err">
          <div className="flex gap-3">
            <span className="text-[18px] shrink-0">⚠️</span>
            <div>
              <b>{locale === 'zh' ? '需要作者处理才能恢复排队：' : 'Author Action Required:'}</b>
              <div className="text-[13px] mt-0.5 opacity-95">
                {pr.blockingReason ??
                  (locale === 'zh'
                    ? '存在阻塞标签，请前往 GitHub PR 查看机器人日志。'
                    : 'Blocking label detected; check GitHub PR checks.')}
              </div>
            </div>
          </div>
          {fixCommand ? (
            <div
              className="rounded-xl p-3 flex items-center justify-between gap-3"
              style={{ background: '#051026', color: '#F1F5F9' }}
            >
              <code className="mono text-[12px] truncate select-all">{fixCommand}</code>
              <CopyButton
                text={fixCommand}
                label={locale === 'zh' ? '复制修复命令' : 'Copy Fix'}
                locale={locale}
                className="h-7 px-3 rounded-lg text-[11px] font-semibold text-white bg-[#155CE8] shrink-0"
              />
            </div>
          ) : null}
        </div>
      ) : isSynced ? (
        <div className="mt-4 rounded-2xl p-5 flex gap-3 tint-ok">
          <span className="text-[18px] shrink-0">🎉</span>
          <div>
            <b>{locale === 'zh' ? 'WinGet 目录已收录目标版本' : 'Target version listed in the WinGet catalog'}</b>
            <div className="text-[13px] mt-0.5 opacity-90">
              {locale === 'zh'
                ? `已查到 ${pr.publishedVersion}。安装前可在本机核对版本与设备兼容性。`
                : `Version ${pr.publishedVersion} is listed. Check availability on your device before installing.`}
            </div>
          </div>
        </div>
      ) : pr.stage === 'validating' ? (
        <div className="mt-4 rounded-2xl p-5 flex gap-3 tint-warn">
          <span className="text-[18px] shrink-0">⏳</span>
          <div>
            <b>
              {locale === 'zh'
                ? '正在等待 Azure 自动化沙箱验证。'
                : 'Azure Sandbox Validation Running.'}
            </b>
            <div className="text-[13px] mt-0.5 opacity-90">
              {locale === 'zh'
                ? '流水线正在校验安装包 SHA256、SmartScreen 信誉与静默安装行为，通常 5–15 分钟内自动亮绿灯进入排队。'
                : 'Verifying installer SHA256 and silent install behavior; usually completes in 5–15 minutes.'}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-4 rounded-2xl p-5 flex gap-3 tint-ok">
          <span className="text-[18px] shrink-0">✅</span>
          <div>
            <b>{locale === 'zh' ? '你不需要做任何事。' : 'No action needed from you.'}</b>
            <div className="text-[13px] mt-0.5 opacity-90">
              {locale === 'zh'
                ? '自动校验已通过，正在等待人工复核。排名按提交时间统计，实际审核顺序可能变化。'
                : 'Automated checks passed. Rank is based on submission time. Actual review order can vary.'}
            </div>
          </div>
        </div>
      )}

      {hasValidPkgId && pr.lane !== 'removal' && (
        <div className="mt-3 flex gap-3 flex-wrap items-center text-[13px]">
          <SpaLink to={{ name: 'package', id: pr.packageId, target: pr.targetVersion ?? undefined, pr: pr.prNumber }}
            className="rounded-xl tint-brand px-4 py-2 font-semibold" locale={locale} onNavigate={onNavigate}>
            {locale === 'zh' ? '查看目录与目标版本 →' : 'Compare catalog and target →'}
          </SpaLink>
          <span style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '关注记录仅保存在此浏览器，回访首页查看变化。' : 'Follows are saved here. Return to Home to see changes.'}
          </span>
        </div>
      )}

      {hasValidPkgId && pr.lane === 'newpkg' && !pr.publishedVersion && !data.package?.latestVersion &&
        !isMerged && !pr.publication && pr.stage !== 'blocked' && (
          <div className="mt-5">
            <DiscoveryShelf placement="pr" packageId={pr.packageId} locale={locale} onNavigate={onNavigate} />
          </div>
        )}

      {/* README Badge & Share Card Grid */}
      <div className="mt-8 grid md:grid-cols-2 gap-4">
        <div className="rounded-2xl p-5 flex flex-col justify-between" style={{ background: 'var(--s1)' }}>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="text-[13px] font-semibold">
                {locale === 'zh' ? 'README 实时徽章' : 'Live README Badge'}
              </div>
              {hasValidPkgId && (
                <div
                  className="inline-flex items-center p-0.5 rounded-lg text-[11.5px]"
                  style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
                >
                  <button
                    type="button"
                    onClick={() => setBadgeScope('pkg')}
                    className={`h-6 px-2.5 rounded-md cursor-pointer transition-colors ${
                      effectiveBadgeScope === 'pkg'
                        ? 'bg-[var(--brand)] text-white font-semibold'
                        : 'hover:opacity-85'
                    }`}
                  >
                    {locale === 'zh' ? '永久包徽章 · 推荐' : 'Package ★'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBadgeScope('pr')}
                    className={`h-6 px-2.5 rounded-md cursor-pointer transition-colors ${
                      effectiveBadgeScope === 'pr'
                        ? 'bg-[var(--brand)] text-white font-semibold'
                        : 'hover:opacity-85'
                    }`}
                  >
                    {locale === 'zh' ? `仅此 PR (#${pr.prNumber})` : `PR #${pr.prNumber}`}
                  </button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <img
                src={activeBadgePreviewSrc}
                alt={
                  effectiveBadgeScope === 'pkg'
                    ? `winget ${pr.packageId} badge`
                    : `winget PR #${pr.prNumber} badge`
                }
                height={20}
                className={`h-[20px] w-auto ${
                  badgeStyle === 'flat-square' ? 'rounded-none' : 'rounded-[3px]'
                }`}
              />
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
              className="mono text-[11px] mt-3 p-2.5 rounded-lg truncate select-all"
              style={{ background: 'var(--s0)', color: 'var(--muted)' }}
            >
              {badgeMd}
            </div>
            <div className="text-[11px] mt-2" style={{ color: 'var(--muted)' }}>
              {effectiveBadgeScope === 'pkg'
                ? locale === 'zh'
                  ? '收录前显示审核状态，收录后显示目录中的当前版本'
                  : 'Displays live queue rank now, then auto-tracks every future version release'
                : locale === 'zh'
                  ? `仅追踪本次 PR #${pr.prNumber} 的审核与刷库进度`
                  : `Tracks only PR #${pr.prNumber} review and CDN sync status`}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <CopyButton
              text={badgeMd}
              label={locale === 'zh' ? '复制 Markdown' : 'Copy Markdown'}
              locale={locale}
              analyticsEvent="copy_badge_code"
              analyticsParams={{
                scope: effectiveBadgeScope,
                format: 'markdown',
                style: badgeStyle,
                pr_number: pr.prNumber
              }}
              onCopied={() =>
                onToast(locale === 'zh' ? 'README 徽章代码已复制' : 'Badge Markdown copied')
              }
              className="h-8 px-3.5 rounded-lg text-[12px] font-semibold text-white bg-[var(--brand)]"
            />
            <CopyButton
              text={badgeHtml}
              label={locale === 'zh' ? '复制 HTML' : 'Copy HTML'}
              locale={locale}
              analyticsEvent="copy_badge_code"
              analyticsParams={{
                scope: effectiveBadgeScope,
                format: 'html',
                style: badgeStyle,
                pr_number: pr.prNumber
              }}
              onCopied={() =>
                onToast(locale === 'zh' ? '徽章 HTML 已复制' : 'Badge HTML copied')
              }
              className="h-8 px-3 rounded-lg text-[12px] font-semibold bg-[var(--s0)]"
            />
          </div>
        </div>

        <div className="rounded-2xl p-5 flex flex-col justify-between" style={{ background: 'var(--s1)' }}>
          <div>
            <div className="text-[13px] font-semibold mb-3">
              {locale === 'zh' ? '分享卡片预览' : 'Share Card Preview'}
            </div>
            <div className="rounded-xl overflow-hidden" style={{ background: '#051026', color: '#FFFFFF' }}>
              <div className="p-4">
                <div className="text-[11px] opacity-60">
                  {locale === 'zh' ? 'WinGet Pulse · PR 进度' : 'WinGet Pulse · Live PR Status'}
                </div>
                <div className="font-bold mt-1 truncate">
                  {pr.packageId} {pr.targetVersion ?? ''}
                </div>
                <div className="mt-3 h-1.5 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-1.5 rounded-full"
                    style={{ width: `${progressPct}%`, background: '#318EFD' }}
                  />
                </div>
                <div className="mt-2 flex justify-between text-[11px] opacity-80 mono">
                  <span>
                    {pr.queueRank && pr.laneTotal
                      ? `#${pr.queueRank.toLocaleString('en-US')} / ${pr.laneTotal.toLocaleString('en-US')}`
                      : `#${pr.prNumber}`}
                  </span>
                  <span>
                    {reference ? `${reference.label} · ${reference.value}`
                      : (locale === 'zh' ? '预计 ' : 'ETA ') + eta.full}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              disabled={data.etaPending}
              onClick={() => {
                downloadPrSharePng(data, locale);
                onToast(locale === 'zh' ? '正在导出高清 PNG 分享卡…' : 'Downloading PNG card…');
              }}
              className="h-8 px-3.5 rounded-lg text-[12px] font-semibold text-white cursor-pointer disabled:opacity-50 disabled:cursor-wait"
              style={{ background: 'var(--brand)' }}
            >
              {locale === 'zh' ? '⬇ 保存 PNG 卡片' : '⬇ Save PNG'}
            </button>
            <CopyButton
              text={shareUrl}
              label={locale === 'zh' ? '复制链接' : 'Copy Link'}
              locale={locale}
              className="h-8 px-3 rounded-lg text-[12px] font-semibold bg-[var(--s0)]"
            />
          </div>
        </div>
      </div>

      {/* Maintainer CI/CD Automation Generator */}
      {hasValidPkgId ? (
        <MaintainerAutomationCard
          packageId={pr.packageId}
          catalogVersion={pr.stale ? null : pr.publishedVersion}
          targetVersion={pr.lane === 'removal' || pr.publication === 'closed' ? null : pr.targetVersion}
          prNumber={pr.prNumber}
          locale={locale}
          onToast={onToast}
        />
      ) : null}

      {/* Labels & Geek Local Test Command */}
      <div className="mt-6 rounded-2xl p-5 space-y-4" style={{ background: 'var(--s1)' }}>
        <div>
          <div className="text-[12px] font-semibold mb-2" style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? '当前 GitHub 官方标签' : 'Live GitHub Labels'}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {pr.labels.length > 0 ? (
              pr.labels.map((l) => <GitHubLabelChip key={l} label={l} />)
            ) : (
              <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
                {locale === 'zh' ? '暂无标签（刚提交等待 Bot 打标）' : 'No labels yet'}
              </span>
            )}
          </div>
        </div>

        {!pr.publication ? (
          <div>
            <div className="text-[12px] font-semibold mb-1.5" style={{ color: 'var(--muted)' }}>
              {locale === 'zh'
                ? '等不及过审？在本地抢先验证安装此 PR 清单：'
                : 'Test & install this PR manifest locally right now:'}
            </div>
            <div
              className="rounded-xl p-2.5 pl-3.5 flex items-center justify-between gap-2"
              style={{ background: 'var(--s0)' }}
            >
              <code className="mono text-[11.5px] truncate select-all" style={{ color: 'var(--muted)' }}>
                {localTestCommand}
              </code>
              <CopyButton
                text={localTestCommand}
                label={locale === 'zh' ? '复制' : 'Copy'}
                locale={locale}
                className="h-7 px-2.5 rounded-lg text-[11px] font-semibold tint-brand shrink-0"
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
